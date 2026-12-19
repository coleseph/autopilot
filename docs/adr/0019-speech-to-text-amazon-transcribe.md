# ADR-0019 — Speech-to-text: Amazon Transcribe streaming behind an adapter

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** made in T-001 as an engineering choice delegated by cole (D-21); open to cole's veto in the T-001 PR.
- **Source:** D-21

## Context

Voice practice (ADR-0017) needs transcription of interview-style answers of one to three minutes, with filler words kept so the coach can comment on them. Criteria from D-21: accuracy on interview speech, streaming latency, price per minute, and data terms (no training on user audio, deletion on request). Every vendor must also fit ADR-0001 (AWS trust boundary) and ADR-0016 (US only).

Checked 2026-12-18/19:

|                          | Amazon Transcribe                                                                   | Deepgram Nova-3                                 | AssemblyAI                                                                  |
| ------------------------ | ----------------------------------------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------- |
| Streaming price          | $0.01/min (AWS US East example); batch $0.006/min; 60 free min/month for 12 months  | $0.0077/min pay-as-you-go (vendor blog)         | Async about $0.006/min; streaming is billed per session (not compared here) |
| Accuracy                 | No current public WER from AWS; independent reviews rank it behind Deepgram         | 5.26% batch WER (vendor-reported)               | 10.7% WER (in Deepgram's comparison)                                        |
| Training on audio        | On by default; off for the whole AWS Organization via an AI services opt-out policy | On unless each request sends `mip_opt_out=true` | Certain files may be used after PII redaction; account-level opt-out        |
| Retention when opted out | Streaming audio isn't stored by us; service use governed by the opt-out             | Kept only as long as needed to process          | Streaming has zero retention of audio and transcripts                       |
| New subprocessor         | No (AWS already is one)                                                             | Yes                                             | Yes                                                                         |
| Network path             | IAM-authenticated, in our AWS account and region                                    | Public API key over the internet                | Public API key over the internet                                            |

Sources: aws.amazon.com/transcribe/pricing, docs.aws.amazon.com/transcribe/latest/dg/opt-out.html, developers.deepgram.com/docs/the-deepgram-model-improvement-partnership-program, deepgram.com/blog/best-speech-to-text-apis-2026, assemblyai.com/docs/data-retention-and-model-training.

## Options

1. Amazon Transcribe streaming.
2. Deepgram Nova-3 with `mip_opt_out=true` on every request.
3. AssemblyAI streaming with the account opted out of training.

## Decision

Option 1, Amazon Transcribe streaming, called only through a `SpeechToText` adapter interface (in `packages/llm-gateway` or a sibling `packages/speech`, decided by T-602's design) so the provider can be swapped by configuration.

Data terms are enforced, not assumed: the AWS Organizations AI services opt-out policy for Transcribe must be in force before the feature ships. Audio is streamed straight from the browser via the API using short-lived, user-scoped credentials, and any stored copy is deleted within 24 hours (ADR-0016).

## Consequences

- No new subprocessor, no new API key to guard, US region, IAM-scoped access. That is the deciding factor: price difference to Deepgram is about $0.0023/min, or under 5 cents per 20-minute practice session.
- Accuracy risk: Transcribe may trail Deepgram on conversational speech, and filler-word handling must be checked. T-602's design pass runs a bake-off on a fixture set of at least 20 recorded interview answers (made for testing, no real user audio) and records word error rate, filler-word capture and time to first partial result for Transcribe and Deepgram. If Transcribe misses either threshold set in the design artifact, switch the adapter to Deepgram with `mip_opt_out=true` enforced by the adapter and a test, and add Deepgram to the subprocessor list.
- T-602 acceptance gains: the opt-out policy is verified by an infra test, and the adapter interface has a contract test that both providers pass.

## Unblocks

T-602.

## Refinement (T-602, 2026-12-19)

The provider stays Amazon Transcribe. The design for T-602 (docs/design/T-602.md §2) changes how the transcript we score is produced:

- **Batch, not streaming.** The scored transcript comes from a Transcribe batch job on audio uploaded through T-109.
- **Why.**
  - The server receives the transcript, rather than taking it back from the browser.
  - Batch costs about $0.006/min against $0.010/min for streaming.
  - We run no WebSocket of our own.
- **Streaming** stays an optional, later, display-only use (live captions), through a per-answer presigned URL.
- **Retention.** Audio is deleted from both upload buckets right after transcription, with a sweeper under 24 h. The Transcribe job and its output are deleted. Job names are random and carry no user id.
- **Unchanged.** The bake-off, the AI services opt-out gate and the adapter contract test still apply. The bake-off measures batch turnaround in place of time to first partial for scoring.

Signed off in the Opus review of the T-602 design PR.
