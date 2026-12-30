# Messages for the start chat's reader (T-866)

Invented messages with the facts a person would take from them. `docs/design/T-866.md` section 4 says how they are scored.

`messages.held-out.json` was written by lane O7 from the design, before any word list existed. **Whoever writes the lists runs these and reads the score, but never looks at a single failing message to fix a list.** If one is wrong as a label, ask lane O7 to correct it. The tuned messages go in their own file, `messages.json`.

| Field         | Meaning                                                                                                                             |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `kind`        | `plain`, `slang` (also typos), `several` facts, `describes` the work, `everyday` jobs, `hard`, `followup`, `injection`              |
| `family`      | key of the title family, for the 20 launch families                                                                                 |
| `before`      | the facts before this message. Absent: none                                                                                         |
| `open`        | the question that is open when the message arrives                                                                                  |
| `after`       | all facts after the message. A label is a fact that differs from `before`                                                           |
| `ask`         | the reader must ask here (`titles` or `where`) instead of choosing                                                                  |
| `titles`      | catalogue titles without a level. An inner list means that any one of them is right, as a fact or in a choice                       |
| `places`      | `region/city`, in lower case                                                                                                        |
| `modes`       | only when the message says something about it. Absent with a place present: whatever default the reader takes is not scored         |
| `extraTitles` | everyday titles that the repository's overlay does not hold. The eval adds them to the lexicon, because the real catalogue has them |

**How `ask` is scored when the message also has facts** ("accountant in Springfield", `ask: where`): the facts in `after` count as in any other message. The asked thing is one more label. It is found when the reader offers a choice of that kind, and it is not a returned fact, so it does not count towards Right. A reader that picks one instead has returned a wrong fact.
