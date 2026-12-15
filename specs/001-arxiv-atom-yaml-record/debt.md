# Debt: 001-arxiv-atom-yaml-record

| ID | Source | Location | Debt | Owner |
| --- | --- | --- | --- | --- |
| M4 / H2-ARCH | Constitution ARCH/README Architecture map; ARCHITECTURE.md L115 | ARCHITECTURE.md; docs/architecture/model.c4; docs/architecture/model.json; docs/architecture/README.md; docs/architecture/source-files.csv | Source-derived architecture map still lists removed `buildMetadataYaml` entrypoint and pre-change arXiv parser responsibilities; exact blocking gate for regeneration: LikeC4 1.61.1 not installed and no committed target revision in this non-native staged candidate, so native exports/census cannot be truthfully regenerated here | Follow-up docs/architecture update after commit/tooling available |
| F5-PRE | test-guidelines Try/Catch Ban (pre-existing) | arxiv.ts fileExists/readMaybe; handlers unsafe-tar test | Pre-existing fs try/catch ENOENT probing and test try/catch remain; follow-up audit classified as debt, not holding | Follow-up cleanup option |
