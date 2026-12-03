# Upgrading existing installations

When changing SQLite tables, persisted session JSON, workflow semantics, or the CLI contract that installed skills use, read [the compatibility and release procedure](docs/releasing.md). Account for runs paused on an earlier release, including outstanding visit claims.

For storage changes, append the next numbered migration in `src/migrations/` and register it in `src/storage-format.ts`. Preserve shipped migration implementations. A migration owns its database transformation. The runner owns transaction boundaries and version markers. Keep external commands, filesystem writes, and network calls outside migrations.

Before shipping, fetch release tags and run `npm run verify:release`. It builds the skill packages and tests direct upgrades from historical releases using their actual packaged CLIs.
