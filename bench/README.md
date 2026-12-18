# Benchmarks

Three small tools measure what WECRAWL reads. None of the data they use is part of this repository: you download it yourself, into folders that git ignores (`bench/.data/` and `bench/out/`). See each dataset's page for its licence and credits.

## The quality cases (nothing to download)

```
npm run bench:quality                 # every case, grouped by the package that owns the feature
npm run bench:quality -- --owner p4   # one owner
npm run bench:quality -- --strict     # exit code 1 when a case fails
```

Each case is a small page with a known right answer (`bench/quality/cases.json`, pages in `bench/quality/pages/`). The runner starts a local site, a stand-in for the public web archive and a stand-in for the public search sources, so it never leaves your machine. Cases that need a browser are skipped when there is none. A case that fails on an older version is a feature that is not there yet.

## The extraction benchmark (offline, after one download)

```
npm run bench:download -- wcxb --base <address of the dataset files> [--split test|dev]
npm run bench:wcxb                    # convert every saved page and score it
npm run bench:wcxb -- --pred predictions.json   # score a file of {id: markdown} you already have
```

It prints precision, recall and F1 of the words, the share of expected and forbidden snippets, and a table per page type, twice: as WECRAWL writes the Markdown, and with the addresses of links and images removed (the text only). The output is deterministic: two runs on the same code write the same file.

## The live benchmark (needs the network)

```
npm run bench:download -- csv <address of the CSV file>
npm run bench:live -- --csv bench/.data/live.csv --n 150 --seed 42 [--compare earlier.json] [-- extra flags for the command line]
```

Every page is read by its own process (`wecrawl scrape <url> --json --fresh`, killed after 90 seconds). The same seed and number always pick the same pages. The report gives the coverage (read without error, and at least 10% of the true words found), the mean recall and leak, the latency, the misses by cause, how many pages came from the archive, and the live-only figures that count those pages as misses.

## Fairness rules

- Default settings only. No flag tuned for one address.
- One run, with its date. A figure from a run is a figure of that day: web pages change, and the dataset is older than the web it describes.
- Report the live-only figure and the number of archive copies next to the headline coverage, and the misses by cause.
- Datasets are downloaded by the script and never committed. Addresses are given as arguments, not written in files.
- Compare versions with the same sample (`--compare` says whether it is the same).
