# File uploads (T-109)

Flow: `POST /v1/files/uploads` (declare purpose, name, type, size) → client PUTs to a signed **quarantine** URL (5 min) →
`POST /v1/files/:id/complete` sniffs magic bytes, checks limits, scans, and only then copies the object to the **clean**
bucket → `GET /v1/files/:id/download-url` returns a 5 minute signed URL on the separate files hostname, always
`Content-Disposition: attachment`. Object keys are `users/<user>/<purpose>/<file>`; file names never reach a key.

## Policy per purpose (ASVS V5.1.1; source: `apps/api/src/files/policy.ts`)

| Purpose        | Extensions (declared type must match) | Max size | DOCX max unpacked | DOCX max entries |
| -------------- | ------------------------------------- | -------- | ----------------- | ---------------- |
| resume         | pdf, docx                             | 5 MiB    | 50 MiB            | 500              |
| writing_sample | pdf, docx, txt, md                    | 2 MiB    | 20 MiB            | 500              |
| audio          | webm, ogg/oga, wav, mp3, m4a          | 50 MiB   | n/a               | n/a              |

Always rejected: SVG, HTML, XML and other active content (also when disguised as `.txt`), macro-enabled Office files,
zip entries with `..` or absolute paths, extension/content-type/magic-byte mismatches. A scanner outage leaves the file
`pending` (fail closed); an infected file is `quarantined`, kept in the quarantine bucket and never served.

Server-generated purposes (`artifact`, `trace`, `export`) accept no client bytes. They are encrypted with the user's DEK
before upload (`putServerObject`), bound to the file row id.

## Operating notes

- Production wires `clamdScanner` (ClamAV INSTREAM) and `createS3Store` with two buckets, `quarantine` and `clean`, both
  SSE-KMS with public access blocked. The CDK quarantine bucket and the async scan worker are follow-ups (T-006 hot area).
