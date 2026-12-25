# factory-app

iPhone のホーム画面に置いて使う、操作用の画面です。画面のコードだけが入っています。
読み書きする中身は別の非公開リポジトリにあり、鍵は使う人の端末の中だけに保存します。

- 組み立ての道具は使いません。そのまま GitHub Pages で動きます。
- 通信先は `api.github.com` だけです（`index.html` の CSP）。
- 通知（Web Push）は、宛先を置き場に渡し、受け取った側が直接送ります。鍵の公開側は置き場の `board.json` から読みます。
- 端末に保存する名前は `factory.`、控えは `factory-` で始めます。
- 公開する前に `./check-public.sh` を通します。clone したら `git config core.hooksPath hooks` を一度実行します。
- 画面の部品を変えたら、`sw.js` の `CACHE` の番号を上げます。
