import { useState } from 'react';
import { View } from 'react-native';
import { Button, Card, Text, space } from '../ui';
import { HANDOFF_COPY, type HandoffResult } from './handoff';

/** What happened after "Get my message": the mail app opened, or the text to copy (T-930 D5). */
export function HandoffPanel({
  result,
  copy,
  onClose,
}: {
  readonly result: HandoffResult;
  readonly copy: (text: string) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return (
    <Card accessibilityLiveRegion="polite">
      <View style={{ gap: space.space2 }}>
        {result.kind === 'opened' ? <Text>{HANDOFF_COPY.opened}</Text> : null}
        {result.kind === 'refused' ? <Text>{HANDOFF_COPY.refused}</Text> : null}
        {result.kind === 'text' ? (
          <>
            <Text selectable>{result.text}</Text>
            <Button
              onPress={() => {
                void copy(result.text).then(setCopied);
              }}
            >
              Copy
            </Button>
            {copied === null ? null : (
              <Text>{copied ? HANDOFF_COPY.copied : HANDOFF_COPY.copyFailed}</Text>
            )}
          </>
        ) : null}
        <Button variant="ghost" onPress={onClose}>
          Close
        </Button>
      </View>
    </Card>
  );
}
