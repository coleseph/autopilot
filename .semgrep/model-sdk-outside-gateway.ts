// ruleid: autopilot.model-sdk-outside-gateway
import Anthropic from '@anthropic-ai/sdk';
// ruleid: autopilot.model-sdk-outside-gateway
import OpenAI from 'openai';
// ruleid: autopilot.model-sdk-outside-gateway
const a = require('openai');
// ruleid: autopilot.model-sdk-outside-gateway
const b = await import('@anthropic-ai/sdk');
// ruleid: autopilot.model-sdk-outside-gateway
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
// ok: autopilot.model-sdk-outside-gateway
import { z } from 'zod';
// ok: autopilot.model-sdk-outside-gateway
import { complete } from '@autopilot/llm-gateway';
// ruleid: autopilot.model-sdk-outside-gateway
export * from '@anthropic-ai/sdk';
// ruleid: autopilot.model-sdk-outside-gateway
export { Anthropic } from '@anthropic-ai/sdk';
// ruleid: autopilot.model-sdk-outside-gateway
export * as openai from 'openai';
// ok: autopilot.model-sdk-outside-gateway
export * from './local';
