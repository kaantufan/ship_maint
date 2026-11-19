# System KB (in-app help)

Platform-owned help content for the HELP assistant (web and mobile "App help"). One document, slug `neryth-user-guide`, one file per language: `en/neryth-user-guide.md`, `tr/neryth-user-guide.md`.

Each `## ` section is exactly one retrieval chunk, and retrieval is lexical: keep the question-style heading and the first line ("Also asked:" / "Benzer sorular:") with the phrasings users really type. No `http(s)://` links and no HTML (ingestion rejects them).

When content changes, bump the version (use the date). Re-ingest each language inside the backend container:

`node dist/scripts/ingestSystemKnowledge.js --file <path> --slug neryth-user-guide --language <en|tr> --version <YYYY-MM-DD> --title "<title>"`
