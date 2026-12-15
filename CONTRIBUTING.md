# Contributing

Start with a small reproducible example or describe the workflow in an issue.
Use a feature branch and a focused pull request. Include synthetic examples and
update the README for visible changes. Keep UI text in English.

The worker owns the network, credentials and effects. Declare requests in
`src/protocol.ts` first. The panel uses plain JavaScript and receives plain JSON.
Never send messages, reactions, calls or real issues from tests.

Run these checks from the repository root with Orca installed.

```sh
orca plugin types .
orca plugin validate .
orca plugin test .
node --check panel/app.js
node scripts/check-release.mjs
```

CI covers portable unit tests and basic release checks. The full worker and
bridge suites require Orca. For a local strict type check with TypeScript 5.9
and Node 22 types installed in node_modules use

```sh
npx --no-install tsc --typeRoots .orca/types,node_modules/@types --types node,orca,orca-host,orca-frame,orca-worker,orca-services,orca-testing --skipLibCheck
```

Before distributing, check the repository history and exported tree with
Gitleaks. Run `scripts/public-source.sh > source.tar.gz` from a reviewed commit.
Inspect and test the extracted tree before tagging a release.
