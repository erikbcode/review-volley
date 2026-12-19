---
name: investigate-impact
description: Trace what a code change can break before judging or merging it. Use when reviewing a diff, assessing the risk of a change, or checking that a fix did not leave another broken place behind.
---

# Investigate the impact of a change

A diff shows what changed, not what depended on the old behavior. Find the dependents.

Work from the repository's files. Do not run code from a change you have not judged safe.

1. **List what changed in behavior.** For each hunk, name the functions, types, fields, settings, routes, commands, file formats and messages whose behavior, shape or name differs. A rename or removal counts.
2. **Find every user of each one.** Search the whole repository for call sites, imports, subclasses and implementations, string references (configuration keys, routes, environment variables, serialized field names), and reflection or dynamic lookups that a symbol search misses.
3. **Read the helpers it relies on.** A new caller of a helper inherits its assumptions: null handling, units, ordering, locking, errors thrown.
4. **Check the invariants.** Look at comments, validation and tests near the change for rules such as "always sorted", "called once" or "never null", and confirm the change keeps them.
5. **Read the tests.** Which tests exercise the changed behavior? Which dependents have none? Would the tests fail if the change were wrong?
6. **Check configuration and public surfaces.** Build and CI files, dependency manifests, database migrations, documented APIs, CLI flags and anything another program or an existing user's data relies on.
7. **Look for siblings.** If the change fixes a broken rule in one place, search for other places that break the same rule.

Report each dependent that the change breaks or may break, with its file and line and the concrete input or state that goes wrong. Say what you could not check.
