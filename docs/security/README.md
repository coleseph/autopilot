# Security baseline (T-005)

| File                                             | What it is                                                                                                                                                                         |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [threat-model.md](threat-model.md)               | Assets, data flows, 11 trust boundaries, external services, STRIDE threats per component with controls and owning items, OWASP LLM Top 10 mapping, business limits, residual risks |
| [data-classification.md](data-classification.md) | Every planned table and column with its class (S0–S3), handling flags, owner, RLS and retention                                                                                    |
| [asvs-map.md](asvs-map.md)                       | All 253 OWASP ASVS 5.0.0 Level 1 + 2 requirements, each mapped to roadmap items or N/A with a reason                                                                               |
| [abuse-cases.md](abuse-cases.md)                 | Product misuse (mass applying, spam outreach, scraping misuse and more), each with controls and owning items                                                                       |

The source of truth is the Python register in `register/`; the markdown above is generated from it.

```
register/classification.py   tables, columns, classes, flags, retention
register/asvs_map.py         ASVS section/requirement -> items, or N/A reasons
register/threats.py          components, trust boundaries, threats, abuse cases
register/item_security.py    security acceptance criteria rendered into docs/plan/08 item blocks
asvs/asvs-5.0.0-en.csv       official ASVS 5.0.0 export (OWASP, CC BY-SA 4.0), pinned by SHA-256
tools/gen.py                 regenerate the markdown in this folder
tools/check.py               coverage and consistency checks (exit 1 on failure)
```

## Workflow

```bash
python3 docs/security/tools/gen.py      # after editing anything in register/
python3 docs/security/tools/check.py    # must print OK; T-003 adds it to CI
cd docs/plan/tools && python3 gen.py ../   # re-render the roadmap with security acceptance lines
```

`check.py` enforces T-005's acceptance criteria mechanically: every column has a class and flags consistent with it (S3 must be DEK-encrypted and `never_llm`), every table in doc 04 §3 is in the register, every ASVS L1/L2 requirement resolves to an existing item or an N/A reason, every threat and abuse case has a control and an existing owning item, every `TM-*`/`AB-*` reference resolves, and the generated files are current.

## When to update

- **New table or column** (T-101 and later items): add it to `classification.py` in the same PR. T-101's schema test fails otherwise.
- **New external service, route family or agent capability:** add threats and, if it is reachable by users at scale, an abuse case.
- **Item split, renamed or removed:** `check.py` will name every register entry that points at it.
