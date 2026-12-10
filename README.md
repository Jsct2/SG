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
4. Add a work's character names, nicknames, or emoji in the **Character names and aliases** field, separated by commas. A rule based on your list masks a sentence when it also contains a plot signal or a spoiler-related emoji. The local classifier can flag sentences on its own.

## Datasets (not included)

The datasets are not stored in this repository. Obtain the IMDb and Reddit datasets separately and keep them in the local `data/` directory; `data/` is ignored by Git, so the dataset files will not be uploaded when you push this project.

### IMDb reviews

To retrain the classifier, place the labeled IMDb reviews at `data/archive/IMDB_reviews.json`. The training script expects JSON Lines format (one JSON object per line), with `review_text` and `is_spoiler` fields on each record. Then run:

```bash
python train_classifier.py
```

This writes the generated classifier to `model.js`. The checked-in `model.js` already contains a trained model, so the IMDb dataset is only needed if you want to retrain it.

### Reddit comments

Obtain and place the Reddit episode-comment dataset under `data/` as well. The local copy used during development was organized under `data/archive (1)/` with `filtering/` and `matching/` subfolders. That corpus is not currently read by `train_classifier.py` or loaded by the extension; it is retained for future experiments. Its label meaning should be documented and checked before using it for training.

## Scope of this prototype

- Automatic scanning is enabled on IMDb and Reddit only. Other pages are scanned only after the user presses the extension button.
- Spoiler masking is applied sentence by sentence, so a likely spoiler does not automatically hide the rest of the comment. Sentence detection can be less precise when a site splits one sentence across separate page elements.
- Page text is analyzed in the current tab; it is not sent to a server.
- Settings are saved in browser local storage.
- Detection combines optional user-entered aliases and plot signals with a local classifier trained on a balanced sample of 10,000 IMDb reviews with explicit spoiler labels.
- IMDb reviews are longer than typical social comments, so accuracy on comments is unknown. The separate episode-comment corpus covers eight series but its label direction still needs documentation before it is used for training.
- Rebuild the classifier by running python train_classifier.py.
- Page layouts vary. Some sites may need a site-specific comment parser, and local rules can miss spoilers or flag unrelated text.
