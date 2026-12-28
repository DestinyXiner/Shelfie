# Shelfie – store visits with proof photos

Shelfie records store visits: store number, job type, GPS location, date and time, remarks, product quantities, SERIAL RANGE barcode scans and **proof-of-visit photos**. It works like Omni Data 2 (admin, helpers, shared team account, fast sync, works with no signal), with these differences:

- **Photo field:** every visit needs at least 1 photo and can have up to 3 (the admin can change this per template). Photos come from the camera only.
- **Captions:** each photo has an optional caption box. Drivers can type a caption or tap a quick-pick caption (the admin sets these per template, for example Before, After, Store closed).
- **Stamp:** a band under each photo shows the date, time, store number, GPS position and the caption. The band sits below the picture, so nothing in the photo is covered.
- **Only the admin exports.** Helpers add, edit and view their own visits. They have no Export tab.
- **Exported visits are view only, for everyone (admin included).** Make any corrections in the exported Excel file. The admin can still delete a visit.
- **Export = one ZIP per person**, for example `Shelfie_Ali_2026-12-25_1830.zip`. Each ZIP holds:
  - `visit-details.xlsx`, ending with the photo columns (PHOTO 1, PHOTO 2, PHOTO 3) and then the caption columns (PHOTO 1 CAPTION, PHOTO 2 CAPTION, PHOTO 3 CAPTION).
    - Each photo cell shows the photo's file name, and clicking it opens the photo.
    - A caption cell is blank when nothing was typed or picked.
    - REMARKS stays exactly as the driver typed it.
  - a `photos` folder, with names like `2026-12-25_3008.jpg`, `2026-12-25_3008_2.jpg` (2nd photo) and `2026-12-25_3008b.jpg` (a second visit to the same store that day).

Unzip the file before opening the Excel file, so the links can find the photos folder next to it.

## Setup, in this order (about 15 minutes, once)

Shelfie uses its **own** Firebase project, separate from Omni Data.

### 1. Create the Firebase database (free, no credit card)

1. Go to <https://console.firebase.google.com> and click **Create a project**. Name it `shelfie`, turn **off** Google Analytics, and click **Create project**.
2. In the left menu, open **Databases & Storage › Firestore** and click **Create database**.
   - If it asks for an edition, pick **Standard**.
   - Choose the location **asia-southeast1 (Singapore)**.
   - Choose **Start in production mode**, then click **Create**.
3. Still in Firestore, open the **Rules** tab. Delete everything in the box, paste the whole content of `firestore.rules` from this folder, and click **Publish**.
4. Open **Security › Authentication** (click **Get started** if it shows). On the **Sign-in method** tab, click **Anonymous**, switch it on, and click **Save**.
5. Click the gear icon next to **Project Overview**, then **Project settings**. Under **Your apps**, click the **</>** (web) icon, name it `Shelfie`, leave Firebase Hosting unticked, and click **Register app**. The grey code box shows `const firebaseConfig = { ... }`.

### 2. Firebase settings in config.js

Already done: `config.js` holds the settings for the project **shelfie-68d62**. If you ever make a new Firebase project, replace the values in `config.js` with the new project's `firebaseConfig`. It looks like this:

```js
window.OMNI_FIREBASE_CONFIG = {
  apiKey: "…",
  authDomain: "shelfie-xxxx.firebaseapp.com",
  projectId: "shelfie-xxxx",
  storageBucket: "shelfie-xxxx.firebasestorage.app",
  messagingSenderId: "…",
  appId: "…"
};
```

These values only identify your database. The rules you published are what protect the data.

### 3. Upload to GitHub

Upload **all the files in this folder** to your `Shelfie` repository (there are no sub-folders): **Add file › Upload files**, drag them all in, then **Commit changes**. Turn on **Settings › Pages** (branch `main`, folder `/ (root)`) if it isn't on yet.

### 4. Become the admin on your iPhone

Open the Shelfie link in Safari, add it to the Home Screen, and open it from there. Tap **Make this the admin**. Only the first device can do this.

### After step 4: create one database index (once)

The first time the admin phone opens Shelfie, the Visits tab shows **One-time setup** with a **Create index** button. Tap it: Firebase opens with the index already filled in. Sign in if asked and tap **Save**. It is ready after a few minutes; then close and reopen Shelfie. The button disappears.

The index lets each phone load the visits waiting for export only once instead of twice, which roughly halves the daily reads at month end. Until it exists, everything still works the old way.

If the button doesn't open the right page, make it by hand: **Databases & Storage › Firestore › Indexes › Create index**. Collection ID `visits`, query scope **Collection**, fields `adminExportedAt` Ascending and `createdAt` Ascending. Click **Create**.

### 5. Add your helpers

On the **Team** tab, tap **Add helper**. Enter a name, the number of phones (2 for the shared team) and their templates, then **Share** the join link.

- **iPhone:** the link shows a join code. The helper adds Shelfie to the Home Screen, opens it from there, and pastes the code.
- **Android:** the link joins straight away.

## Client accounts

A client account is for someone who should see the data but not change it, for example your client.

- **Adding one:** on the **Team** tab, tap **Add client**. Give it a name (for example "Client Account") and choose 1–5 phones, then **Share** the join link. Joining works like it does for helpers. You can add several client accounts.
- **What a client sees:** everyone's visits (yours included) and all templates. Every visit opens **view only**: they can't add, edit or delete anything, and the database rules refuse it too.
- **Client export:** on their **Export** tab, the client chooses a template, **All accounts** or one account, and **From**/**To** dates (or **From the earliest visit**).
  - The result is **one Excel file**, with a **NAME** column first showing whose visit it is. Photos are listed by file name as plain text, without the photos; the client can open any photo in the app.
  - **Up to 5 exports a day per client account**, counted across all its phones and reset at midnight (Singapore time). A try that finds no visits doesn't count. The database rules keep the count, so clearing the app doesn't reset it. You, the admin, have no limit.
  - **It never marks anything as exported**, so your month-end export is unaffected.
  - Exporting needs internet, because it reads straight from the database.
- **How far back:** visits and photos are deleted 30 days after your export, so with monthly exports a client can reach roughly the current month plus the previous one.
- **Switching off or deleting** a client works like for helpers. **Delete this client** removes only the client account, its phones and its link.
- Clients get names from a names-only list your phone keeps up to date, so they never see join links.

## Everyday use

- **Team tab:**
  - **Switch an account off**: its phones stop working at once, and its visits are kept. Switched-off helpers are tucked under **Show switched-off** at the bottom of the list.
  - **Delete this helper**: removes the helper for good, with their visits, photos, export history, scanned ranges, phones and join link. It only works once all their visits have been exported, and it needs an internet connection. Exported ZIPs are not affected.
- **Taking photos:** type the store number first (it goes on the photo), then tap **Take photo**. Tap a photo to see it full size. Tap × to remove it.
  - **Caption:** type in the box beside the photo, or tap a quick pick. Tapping the chosen quick pick again clears it.
  - The caption is stamped on the photo as soon as you finish typing, and again on Save if it changed.
  - Changing a caption later (also on a visit already exported) makes a new stamped copy. It keeps the original date, time and GPS.
  - The camera opens directly.
  - A photo picked from the gallery, or taken more than 10 minutes earlier, is refused.
  - A visit can't be saved until it has the minimum number of photos.
- **Unsaved visit:** if the phone closes the app while the camera is open, the visit and its photos come back as **Unsaved visit › Continue**.
- **Export tab** (admin only):
  - **Export all** makes one ZIP per person with their new visits. You can also export one person on their own.
  - Shelfie collects the photos first. Then tap **Share** (iPhone: choose **Save to Files**), or **Save files** on a computer.
  - **Share again** rebuilds an earlier export as the visits are now.
- **After export:**
  - A visit shows **New** until you export it, then **Exported** (on helpers' phones: **Collected**).
  - It then opens view only: no Save button, and photos, captions and scans can't be changed. This is enforced by the database rules too, so it holds even on a phone with an older version of the app.
  - If a helper has a visit open while you export it, their Save is refused with a message telling them to contact you.
  - Helpers can delete a visit only until you have exported it.
- **Hide exported / Hide collected:** a button at the top of the Visits list shows only visits not yet exported. Each phone remembers its own choice.
- **Templates tab:** open a template, then the PHOTO field, to set:
  - the number of photos needed (1–3) and the most allowed (1–3)
  - the quick-pick captions, one per line (up to 12)

  You can add a photo field to any template.

## How long things are kept

Photos are stored in the Firestore database itself, so no credit card is needed. Each photo is shrunk to 1280 pixels on its long side, usually 100–300 KB.

- **Visits and their photos are deleted 30 days after export.** The admin's phone does this about once a day, shortly after you open Shelfie. The export history older than 30 days goes at the same time, so **Share again** only covers the last 30 days.
  - Visits and photos that were never exported are never deleted.
- **Scanned serial ranges are cleared with their visit,** 30 days after export. Until then, a range scanned again by anyone on the team is caught by the duplicate warning. After that it isn't.
- **Free limit:** 1 GiB of storage. At 600 visits a month with 1–2 photos each, expect roughly 0.2–0.4 GiB at the busiest point.
- **Checking usage:** see **Databases & Storage › Firestore › Usage** in the Firebase console.
- **Keep the ZIPs.** After 30 days they are the only copy of the visits and photos.

## If something doesn't work

- **"One setup step left":** `config.js` still says `null`. Do step 2 and upload `config.js` again.
- **"Could not sign this phone in":** check the internet connection and that **Anonymous** sign-in is on.
- **"this account isn't allowed to do that":** the rules weren't published, are out of date, or are Omni Data's. Paste Shelfie's latest `firestore.rules` again and click **Publish**.
- **Camera doesn't open:** iPhone: Settings › Safari › Camera › Allow. Android: allow the camera for Chrome.
- **"One-time setup" with a Create index button:** the database index isn't made yet, or is still building. See "After step 4" above.
- **Scanning won't start:** Settings › Check scanner shows which part is missing.

## Updating the app later

Upload the changed files. Then, in `sw.js`, change the `VERSION` line (for example `shelfie-v1.5.2`). `config.js` is always fetched fresh. If `firestore.rules` changed, paste it into Firebase and click **Publish** too.

## Files

- `index.html`, `app.css`, `app.js`: the app
- `cloud.js`: connection to the Firebase database
- `config.js`: which Firebase database to use (your settings)
- `firestore.rules`: security rules to paste into Firebase
- `xlsx.js`: writes the Excel file and the ZIP
- `sw.js`: lets the app open with no signal
- `manifest.webmanifest`, `icon-*.png`, `favicon-32.png`: Home Screen name and icon
- `firebase.js`, `barcode-detector.js`, `zxing_reader.wasm`, `quagga.min.js`, `zxing-js.min.js`, `hg-*.woff2`: Firebase, the barcode readers and the font, bundled so everything works offline (licences in `LICENSES.txt`)
