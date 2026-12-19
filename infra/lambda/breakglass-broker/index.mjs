// Lambda entry point: wires the broker to DynamoDB and STS. The AWS SDK v3 clients ship with the
// nodejs26.x runtime, so nothing is bundled. All rules live in broker.mjs.
import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  ScanCommand,
  UpdateItemCommand,
} from '@aws-sdk/client-dynamodb';
import { AssumeRoleCommand, STSClient } from '@aws-sdk/client-sts';
import { CONSOLE_OPS, REVIEW_OPS, createBroker } from './broker.mjs';

const TABLE = process.env.TABLE_NAME;
const ddb = new DynamoDBClient({});
const sts = new STSClient({});

// Items hold only strings and numbers, so the attribute encoding is a few lines (no extra package).
const marshall = (o) =>
  Object.fromEntries(
    Object.entries(o).map(([k, v]) => [
      k,
      typeof v === 'number' ? { N: String(v) } : { S: String(v) },
    ]),
  );
const unmarshall = (o) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.N !== undefined ? Number(v.N) : v.S]));

const conditional = async (fn) => {
  try {
    await fn();
    return true;
  } catch (e) {
    if (e instanceof ConditionalCheckFailedException) return false;
    throw e;
  }
};

const store = {
  async get(id) {
    const out = await ddb.send(
      new GetItemCommand({ TableName: TABLE, Key: marshall({ id }), ConsistentRead: true }),
    );
    return out.Item ? unmarshall(out.Item) : null;
  },
  create: (item) =>
    conditional(() =>
      ddb.send(
        new PutItemCommand({
          TableName: TABLE,
          Item: marshall(item),
          ConditionExpression: 'attribute_not_exists(id)',
        }),
      ),
    ),
  async list() {
    const items = [];
    let key;
    do {
      const out = await ddb.send(
        new ScanCommand({ TableName: TABLE, ExclusiveStartKey: key, ConsistentRead: true }),
      );
      for (const i of out.Items ?? []) items.push(unmarshall(i));
      key = out.LastEvaluatedKey;
    } while (key && items.length < 500);
    return items;
  },
  approve: (id, approverId, now, notBefore) =>
    conditional(() =>
      ddb.send(
        new UpdateItemCommand({
          TableName: TABLE,
          Key: marshall({ id }),
          UpdateExpression: 'SET #s = :approved, approverId = :a, approvedAt = :t',
          ConditionExpression: '#s = :pending AND requesterId <> :a AND createdAt >= :nb',
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: marshall({
            ':approved': 'approved',
            ':pending': 'pending',
            ':a': approverId,
            ':t': now,
            ':nb': notBefore,
          }),
        }),
      ),
    ),
  markIssued: (id, requesterId, now, notBefore) =>
    conditional(() =>
      ddb.send(
        new UpdateItemCommand({
          TableName: TABLE,
          Key: marshall({ id }),
          // An issued item has no expiry until it is reviewed (see RETENTION_SECONDS).
          UpdateExpression: 'SET #s = :issued, issuedAt = :t REMOVE expiresAt',
          ConditionExpression: '#s = :approved AND requesterId = :r AND approvedAt >= :nb',
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: marshall({
            ':issued': 'issued',
            ':approved': 'approved',
            ':r': requesterId,
            ':t': now,
            ':nb': notBefore,
          }),
        }),
      ),
    ),
  async listUnreviewed() {
    const items = [];
    let key;
    do {
      const out = await ddb.send(
        new ScanCommand({
          TableName: TABLE,
          ExclusiveStartKey: key,
          ConsistentRead: true,
          Limit: 100,
          FilterExpression: '#s = :issued AND attribute_not_exists(reviewedAt)',
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: marshall({ ':issued': 'issued' }),
        }),
      );
      for (const i of out.Items ?? []) items.push(unmarshall(i));
      key = out.LastEvaluatedKey;
    } while (key && items.length < 200);
    return items;
  },
  markReviewed: (id, now, expiresAt) =>
    conditional(() =>
      ddb.send(
        new UpdateItemCommand({
          TableName: TABLE,
          Key: marshall({ id }),
          UpdateExpression: 'SET reviewedAt = :t, expiresAt = :e',
          ConditionExpression: '#s = :issued AND attribute_not_exists(reviewedAt)',
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: marshall({ ':issued': 'issued', ':t': now, ':e': expiresAt }),
        }),
      ),
    ),
};

const broker = createBroker({
  store,
  // BROKER_MODE is fixed by the deployment: the console's function cannot mark reviews, the review job's cannot issue.
  ops: process.env.BROKER_MODE === 'review' ? REVIEW_OPS : CONSOLE_OPS,
  roleArn: process.env.BREAKGLASS_ROLE_ARN,
  environment: process.env.BREAKGLASS_ENVIRONMENT,
  region: process.env.AWS_REGION,
  log: (line) => console.log(JSON.stringify(line)),
  async assumeRole({ roleArn, sessionName, sourceIdentity, seconds, tags }) {
    const out = await sts.send(
      new AssumeRoleCommand({
        RoleArn: roleArn,
        RoleSessionName: sessionName,
        SourceIdentity: sourceIdentity,
        DurationSeconds: seconds,
        Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
      }),
    );
    const c = out.Credentials;
    return {
      accessKeyId: c.AccessKeyId,
      secretAccessKey: c.SecretAccessKey,
      sessionToken: c.SessionToken,
      expiration: c.Expiration.getTime(),
    };
  },
});

export const handler = (event) => broker(event);
