# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

Four more labels are this repo's own:

- `bug`: something built does not do what its tests, its doc comments, an ADR, or an issue say it does.
- `priority`: the maintainer's current priority, taken up before anything else that is ready.
- `low-priority`: when triaging or handing issues to agents, every other ready issue comes first.
- `deferred`: acknowledged, and waiting until the maintainer removes the label before it can be triaged/started.
