# Privacy

**On your machine.** WE-CRAWL has no account and no key. What you read and what you search for go from your machine straight to the sites and search engines concerned, never through a server of ours. Pages are kept in a small cache in `~/.wecrawl`, which you can delete at any time.

**Your accounts.** With `--sign-in` or `wecrawl login`, you type your password on the site itself, in a window of your own browser program. WE-CRAWL never asks for it, sees it or keeps it. The session stays in a browser profile in `~/.wecrawl`, on your machine, and is used only when you ask for it. To tell whether you are signed in, WE-CRAWL looks at the names of the site's cookies, not at their values. While the sign-in window is open, it also looks at the addresses of that window's tabs, to close it once you are signed in; it does not enter the pages. The session is kept for as long as the site allows; `wecrawl logout` erases it. The name of the site and the day are noted, so that you are not asked twice. It also notes when it last read a page of each network, to keep its pause. What is read with your account is never put in the cache nor asked from an archive. With `--private`, the session is erased after the read and nothing of this is written.

**Your folders.** WE-CRAWL opens a folder of your computer only after you added it with `wecrawl folder add`. It reads and never writes there. The list of these folders is kept in `~/.wecrawl/folders.json`. What your AI program asks for goes to that program, like what you type to it, and to nobody else. The texts stay in memory and are not kept on disk by WE-CRAWL. Files whose name says they hold passwords or keys are not opened. `wecrawl folder remove` closes a folder.

**The count.** Once a day, and a few times more on a day when many pages are read, the program adds to a public count of users and of pages and documents read, by downloading small files from the project's GitHub releases page. GitHub sees that download as it sees any other. No address, search, file name or text is sent. `WECRAWL_COUNT=off` stops it. Details: [The count of users and pages](README.md#the-count-of-users-and-pages).

**The live view of VS Code.** While it is open, WE-CRAWL writes where a read stands in `~/.wecrawl/live`, on your machine: the step, the size and the name of the site, never the full address nor the text. The file is removed when the program ends. Private reads are not shown.

**A public server** (`wecrawl serve --public`). Whoever runs it is responsible for it. The program uses the network address of a caller for one thing: sharing the server fairly. That address stays in memory and is never written. The addresses and questions sent to the server reach the sites and search engines they concern, and pages that were read may stay in the server's cache.

**Questions**: [open an issue](https://github.com/wifi-x-be/WE-Crawl/issues). Security matters: see [SECURITY.md](SECURITY.md).
