# Private

A section of the site that lists my unlisted links (Shelf and the like).
It lives at `/private` (or `?tab=private`). It is not in the public nav.

## What is protected, and what is not

- The list is encrypted. The repo is public, so `src/Private/vault.json` holds only ciphertext.
  The browser decrypts it after I unlock.
- The pages the list points to are not protected. Anyone who has a page's address can open it.
  The section hides where things are. It does not lock them.
- The ciphertext is public forever (git history keeps every version).
  So the passphrase must be strong: four or more random words, or a long password-manager password.
- A device link is as good as the key. Treat it like a password.

## How it works

- A random 256-bit vault key encrypts the list (AES-256-GCM).
- The vault key is kept in this Mac's Keychain (service `elanroth-site-private`, account `vault-key`).
- Optionally, a passphrase also opens it (PBKDF2-SHA-256, 600 000 iterations, wrapping the vault key).
- Code: `vault.ts` (crypto, shared by the site and the CLI), `entry.ts` (catches device links),
  `deviceStore.ts` (remembers a device), `PrivateSection.tsx` (the page), `scripts/private.ts` (the CLI).

## Three ways to unlock

1. **Device link**: `https://elanroth.github.io/private#k=<key>`. Opening it unlocks and remembers the device.
   The key never reaches the server (it is in the `#` part), and the page removes it from the address bar at once.
   Browser history may still keep the link, so clear it on a shared machine.
2. **Remembered device**: after an unlock with "Stay unlocked on this device", the browser keeps a key it can use but cannot read back.
   A "Private" button then shows in the nav. "Lock" forgets it.
3. **Passphrase**: type it on the lock screen. A password manager can save it.
   The same field also takes a pasted device key (the 43 characters after `#k=`).

Private browsing windows can unlock, but forget it when the tab closes.

## Commands

Run as `npm run private -- <command>`. No command prints the key or the passphrase.

| Command | Example |
| --- | --- |
| Start a vault (once) | `npm run private -- init` |
| Start over, keeping nothing | `npm run private -- init --force` |
| What is there | `npm run private -- status` |
| List links | `npm run private -- list` |
| Add a link | `npm run private -- add --title "Shelf" --url /pdf-shelf/ --note "Phone reader" --pin` |
| Add to a group, at a place | `npm run private -- add --title "Notes" --url https://example.com/n --group backstage --before shelf` |
| Change a link | `npm run private -- set shelf --title "The Shelf" --no-pin --group play` |
| Clear a note | `npm run private -- set shelf --note ""` |
| Remove a link | `npm run private -- remove shelf` |
| Add a group | `npm run private -- group add work --title "Work" --before read` |
| Rename a group | `npm run private -- group rename work --title "Work things"` |
| Remove an empty group | `npm run private -- group remove work` |
| Plain list out | `npm run private -- export -o /tmp/list.json` |
| Plain list back in (replaces all) | `npm run private -- apply /tmp/list.json` |
| Find dead links | `npm run private -- check` |
| Set or change the passphrase | `npm run private -- passphrase` |
| Drop the passphrase | `npm run private -- passphrase --remove` |
| Key onto a second Mac | `npm run private -- login` |
| Enrol this Mac's browser | `npm run private -- open` |
| Enrol a phone | `npm run private -- qr` |
| New key | `npm run private -- rotate` |

Notes:

- `add` makes the id from the title, puts the link in `read`, and dates it today.
  It refuses an id or url that is already there.
- Urls must be `https://…`, or a path on this site starting with `/` or `?`.
- Groups: `read` Read, `play` Play and tools, `people` For other people, `backstage` Behind the scenes.
  Pinned links show first, as big cards. The order in the list is the order on the page.
- `export` writes the list unencrypted. Delete the file when done and never commit it.
- `check` fetches every link from `https://elanroth.github.io` (or `--base`). 401 and 403 count as
  "needs sign-in". 404, 410, 5xx and network errors count as dead, and it exits 1.
  A 404 from github.com is only reported ("private or gone"): GitHub hides private repos that way.
  The page also marks same-site links that answer 404 with a small "missing" tag.
- `open` and `qr` take `--base http://localhost:5173` to enrol a dev server.

## Add a link and ship it

1. `npm run private -- add --title "…" --url …`
2. `git add src/Private/vault.json && git commit -m "Private: add …"`
3. Open a PR and merge it. The merge deploys the site.

Only `vault.json` changes. It is safe to commit; it is ciphertext.

## A second Mac

Clone the repo, then `npm run private -- login` and type the passphrase.
That stores the vault key in the new Mac's Keychain. Then `npm run private -- open` to enrol its browser.

## If a device or a link leaks

Run `npm run private -- rotate`. It makes a new key, re-encrypts the list, and stores the new key in the Keychain
(the old one is kept as `vault-key-previous`). It asks for the passphrase to wrap the new key
(or use `--drop-passphrase` and set a new one after). Commit and ship `vault.json`.
Every phone and browser must then be enrolled again (`open`, `qr`, or the passphrase).
If the passphrase leaked, change it with `passphrase` after rotating.

Rotating stops old devices from reading new versions of the list.
It cannot take back what someone already saw, and old ciphertext stays in git history.
If a linked page itself must stay hidden, move it to a new address too.

## If both the key and the passphrase are lost

The list cannot be recovered. Nobody can decrypt it. The linked pages are untouched.
Run `npm run private -- init --force` and add the links again.
A Time Machine backup of the Keychain, or a passphrase kept in a password manager, avoids this.

## Tests

`npx vitest run src/Private scripts`. They use a throwaway key and a temporary vault,
and never touch the Keychain or the real `vault.json`.
