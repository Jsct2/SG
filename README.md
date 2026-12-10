# SpoilerGuard

SpoilerGuard is a local-first Chromium extension prototype for finding and hiding possible spoilers on the page you are viewing. The same unpacked extension folder works in Chrome and Microsoft Edge.

## Load it in Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Choose **Load unpacked** and select this folder.

## Load it in Microsoft Edge

1. Open edge://extensions.
2. Turn on **Developer mode**.
3. Choose **Load unpacked** and select this folder.
4. If it is already loaded, click its reload icon after updating files.

Microsoft Edge documents these Developer mode and Load unpacked steps in its [extension sideloading guide](https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/getting-started/extension-sideloading).

## Use the extension

1. Open an IMDb or Reddit page. SpoilerGuard scans those sites automatically and opens an in-page alert when it masks likely spoilers.
2. On another ordinary website, open SpoilerGuard and choose **Scan this page**.
3. Click a covered passage to reveal it. Click again to cover it.

## Scope of this prototype

- Automatic scanning is enabled on IMDb and Reddit only. Other pages are scanned only after the user presses the extension button.
- Page text is analyzed in the current tab; it is not sent to a server.
- Settings are saved in browser local storage.
- Detection combines optional user-entered aliases and plot signals with a local classifier trained on a balanced sample of 10,000 IMDb reviews with explicit spoiler labels.
- IMDb reviews are longer than typical social comments, so accuracy on comments is unknown. The separate episode-comment corpus covers eight series but its label direction still needs documentation before it is used for training.
- Rebuild the classifier by running python train_classifier.py.
- Page layouts vary. Some sites may need a site-specific comment parser, and local rules can miss spoilers or flag unrelated text.
