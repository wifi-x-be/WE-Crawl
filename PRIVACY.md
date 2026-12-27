# Privacy

**On your machine.** WE-CRAWL has no account and no key. What you read and what you search for go from your machine straight to the sites and search engines concerned, never through a server of ours. Pages are kept in a small cache in `~/.wecrawl`, which you can delete at any time.

**The count.** Once a day at most, the program adds one to a public count of users and pages, by downloading small files from the project's GitHub releases page. GitHub sees that download as it sees any other. No address, search or page text is sent. `WECRAWL_COUNT=off` stops it. Details: [The count of users and pages](README.md#the-count-of-users-and-pages).

**A public server** (`wecrawl serve --public`). Whoever runs it is responsible for it. The program uses the network address of a caller for one thing: sharing the server fairly. That address stays in memory and is never written. The addresses and questions sent to the server reach the sites and search engines they concern, and pages that were read may stay in the server's cache.

**Questions**: [open an issue](https://github.com/wifi-x-be/WE-Crawl/issues). Security matters: see [SECURITY.md](SECURITY.md).
