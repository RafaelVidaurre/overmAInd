# Releasing overmAInd

The package manifest supplies the version for the CLI and both skill packages. Ship the same version under a matching annotated Git tag and GitHub Release. Choose a patch version for compatible fixes, a minor version for new behavior, and document any compatibility changes explicitly while the major version is zero. Keep published tags fixed.

1. Start with a clean checkout and fetch the previous release tag. Use Node.js 24+ and npm. Run `npm version VERSION --no-git-tag-version` to update the manifest and shrinkwrap. Update the install examples and release notes.
2. Run `npm ci`, `npm test`, and `npm run package:skills`. The two installed skills embed identical runtime archives and the release packages ship npm shrinkwraps. Run `npm run test:upgrade -- PREVIOUS_TAG` to check a real existing claim, wait, loop, and history across the two packages. If the run format changes, add tests for its migration, rollback on failure, and refusal by older supported clients.
3. Review the diff, including the two bundled skill archives. Commit and push the verified tree. Create the annotated `vVERSION` tag on that commit. Publish the release with `gh release create vVERSION --verify-tag`, attaching the versioned CLI and skills archives and their `SHA256SUMS`. Include upgrade and rollback details for users.
4. In a fresh project, install the tagged skill from GitHub and check its bundled CLI version. Install the standalone release archive in a clean npm prefix and check the same version.

Storage format numbers cover the SQL tables and the session JSON. Increment the format when a prior guarded binary could misinterpret or overwrite the new representation. Check compatibility under the writer lock and migrate inside the existing transaction. Viewers and inspection commands must also read a compatible snapshot. A release that changes the layout must specify how to restore a consistent database backup before running an older incompatible binary.
