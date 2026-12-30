"""Data classification register (T-005).

Every planned table and column, with its class (S0-S3, doc 05 section 1) and handling flags.
This file is the contract T-101 builds the schema against: a CI test added by T-101 fails when a
Drizzle column is missing here or carries a different class (see item_security.py, T-101).

The tables themselves are in tables/, one file per area, run in file name order with `table`, `U`, `G` and
`KEEP` below as globals. An item that adds tables gives them a file of their own, such as
tables/candidate_visibility.py: nothing lists the files, so two items never edit the same lines (T-861).

Flags (a column may carry several):
  E  field-level encryption with the user's DEK (AES-256-GCM, row id as AAD); column named enc_*
  K  encrypted with a dedicated KMS key separate from user DEKs (third-party credentials)
  H  stored only as a keyed hash (HMAC-SHA-256 with a server pepper), never as plaintext
  N  never_llm: the gateway rejects any route input containing this field
  U  untrusted third-party text (job postings, form labels, emails, web pages): prompt-injection
     carrier; only routes with no tools and schema-only output may read it
  P  pointer: the column holds an object key or id; its class is the class of the referenced object
  F  free text or user-authored content (anything the user types, or generated text about them);
     never readable by the analytics role (T-101)

Rules enforced by tools/check.py:
  - every column has a class in S0..S3
  - every S3 column carries E or P, and N
  - every K column is S2 or S3
  - every user-owned table has rls=True and a user_id column
  - F is only set on S1/S2 columns; analytics grants in packages/db/migrations cover only S0/S1
    columns without E/K/H/F, and none on tables with analytics=False or owner system
Logging rule (T-105): S2 values are redacted in logs and traces; S3 values and E/K/H columns are
never logged at all, not even redacted fragments.
"""
import pathlib
import runpy

T = []

def table(name, domain, owner, item, retention, cols, rls=None, note="", analytics=None):
    """owner: user (row belongs to one user; RLS on user_id), global (shared reference data,
    read-only to the app role), system (platform-internal; no end-user access)."""
    T.append(dict(name=name, domain=domain, owner=owner, item=item, retention=retention,
                  rls=(owner == "user") if rls is None else rls, note=note,
                  analytics=(owner != "system") if analytics is None else analytics,
                  cols=[dict(zip(("name", "cls", "flags", "note"), c + ("",) * (4 - len(c)))) for c in cols]))

# Shorthands for columns every user-owned table carries.
def U(*extra):
    return [("id", "S1", "", "uuid v7"), ("user_id", "S1", "", "RLS key")] + list(extra) + [
        ("created_at", "S1"), ("updated_at", "S1")]

def G(*extra):
    return [("id", "S0", "", "uuid v7")] + list(extra) + [("created_at", "S0"), ("updated_at", "S0")]

KEEP = "until the user deletes it or the account (crypto-shred, D-16)"

for _area in sorted((pathlib.Path(__file__).resolve().parent / "tables").glob("*.py")):
    runpy.run_path(str(_area), init_globals=dict(table=table, U=U, G=G, KEEP=KEEP))
