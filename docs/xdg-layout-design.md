# Server layout 2 (pointer)

This file held the design of server layout 2 (program, configuration and state apart, a `current` link, `clo upgrade` as a flip of that link), written on 2026-12-15 before any of it was built. The design has since been implemented, and this file is no longer the contract.

- **The contract is [server-layout.md](server-layout.md)**, which describes the code as it is: where things are and how the layout is detected (section 2), the installer's two forms (3a), the launcher (4), the unit (6), `clo install` (7), the "not current" refusal (9), `clo move` including the move from a layout 1 directory (9a), `clo upgrade` (9b), and what is not verified (10).
- The owner's decisions are in `DECISIONS.md` under 用户定的（2026-12-15，服务器版的新布局）; the development choices, the places where the code settled something the design left open and the places where it deviates from the design are under 开发时定的，用户还没有确认（2026-12-15，服务器版的新布局）.
- The design text itself is in the git history of this file.

Status, as in the contract: layout 2 is offline-tested only (and its install steps ran in a container in CI). Nothing of it has run on a real server; the run and the upgrade round on the owner's server on 2026-12-15 were layout 1 and do not count as verification of layout 2.
