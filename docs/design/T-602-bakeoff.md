# T-602 speech to text bake-off

Status: **not run yet.** The sandbox cannot reach AWS, so this needs cole (or any machine with credentials). `pnpm speech:bakeoff` overwrites this file with the results.

## What it does

`packages/speech/bakeoff` holds 24 test answers (8 fluent, 8 with scripted fillers, 8 fast with accented voices; design section 9). The live run:

1. synthesizes each answer with Amazon Polly (neural, SSML `rate`), so no real user audio is involved;
2. uploads it under a random test user's `users/<uuid>/audio/<uuid>` key in a test bucket;
3. runs it through the Transcribe adapter and deletes everything it created;
4. reports WER (case, punctuation and fillers ignored), filler recall and batch turnaround.

Thresholds for Transcribe (ADR-0019): WER ≤ 12% on fluent fixtures and ≤ 18% overall, filler recall ≥ 70%, turnaround p90 ≤ 45 s for a 2-minute answer. A failed job counts as a miss.

## Running it

```
STT_LIVE=1 BAKEOFF_BUCKET=<test bucket with SSE-KMS> BAKEOFF_KMS_KEY=<alias or arn> \
AWS_REGION=us-east-1 pnpm speech:bakeoff
```

The run needs `polly:SynthesizeSpeech`, `transcribe:*` on the job, and put, get and delete on the test bucket. The exit code is 1 when a threshold is missed.

## If Transcribe misses a threshold

Per ADR-0019: build the Deepgram adapter with `mip_opt_out=true` forced by the adapter and a test, list Deepgram as a subprocessor, and put the decision to cole on a card. The adapter port and contract suite in `packages/speech` already support a second provider.

Optionally record 4 of the fixtures yourself for natural disfluency; add them as extra fixtures with their reference transcripts.
