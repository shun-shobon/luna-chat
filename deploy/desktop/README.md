# デスクトップ

エージェント専用のデスクトップを任意で配備できる。人は neko（WebRTC 画面共有）で同じ画面を見てマウス・キーボード操作に加われる。Luna 本体とは独立した systemd サービス群で、Ubuntu 24.04 ホストに `install.sh` を root で実行して導入する。Luna のコードはデスクトップを参照せず、エージェントはワークスペースの skill `luna-desktop` 経由でのみ操作する。

neko のパスワードを知る者は、エージェントのログイン済み Chrome を含むデスクトップを見て操作できる（LAN 待ち受け）。

## サービス

| サービス                  | 内容                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `luna-desktop-xvfb`       | 画面 `:99`（1920×1080 固定）                                                                                        |
| `luna-desktop-wallpaper`  | 壁紙（`LUNA_HOME/desktop/wallpaper` があれば `feh`、なければ単色）                                                  |
| `luna-desktop-openbox`    | ウィンドウマネージャー                                                                                              |
| `luna-desktop-topbar`     | 上のバー（tint2）                                                                                                   |
| `luna-desktop-dock`       | 下のドック（tint2）                                                                                                 |
| `luna-desktop-dbus`       | デスクトップ D-Bus セッション（AT-SPI バスを含む）                                                                  |
| `luna-desktop-pulseaudio` | 音声出力先（null sink）                                                                                             |
| `luna-desktop-chrome`     | Google Chrome（`LUNA_HOME/desktop/chrome-profile` でログイン維持、CDP `127.0.0.1:9222`・AT-SPI 有効、終了時再起動） |
| `luna-desktop-neko`       | neko（`8080/tcp` 閲覧・API、`59000/udp` WebRTC）                                                                    |
| `luna-desktop.target`     | 上記をまとめて起動・停止                                                                                            |

すべて実行ユーザー `luna` で動き、共通環境変数は `/opt/luna-desktop/etc/session.env` に置く。

## neko と skill

- **neko**: 設定は `/opt/luna-desktop/etc/neko.yaml` とホスト固有の `/etc/luna-desktop/neko.env`（root のみ読取可、`install.sh` が未作成時に自動生成）に分ける。multiuser 認証、操作した人が操作権を得る `implicit_hosting`（エージェント操作とは排他にしない）、視聴中のみエンコード。
- **skill `luna-desktop`**: `install.sh` が `LUNA_HOME/workspace/.agents/skills/luna-desktop/` へ上書き配置する（操作方法・CDP・スクリーンショット仕様は [skill/luna-desktop/SKILL.md](./skill/luna-desktop/SKILL.md) を参照）。
