<div align="center">
<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="build/icon-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="build/icon.png" />
    <img src="build/icon.png" width="42" align="top" alt="Project Carminium">
  </picture>
  Project Carminium
</h1>
<p>
  <span>Material You デザインにこだわった、ローカル / Navidrome / WebDAV 対応のローカル寄り音楽プレイヤー</span>
</p>

_このリポジトリのプロジェクトでは AI ツールを補助的に使用しています。_

[![スター](https://img.shields.io/github/stars/Seirai-Haraguchi/Project-Carminium?style=for-the-badge&color=orange&label=%E3%82%B9%E3%82%BF%E3%83%BC)](https://github.com/Seirai-Haraguchi/Project-Carminium)
[![バージョン](https://img.shields.io/github/v/tag/Seirai-Haraguchi/Project-Carminium?include_prereleases&label=%E3%83%90%E3%83%BC%E3%82%B8%E3%83%A7%E3%83%B3&color=yellow&style=for-the-badge)](https://github.com/Seirai-Haraguchi/Project-Carminium/releases)
[![ライセンス](https://img.shields.io/github/license/Seirai-Haraguchi/Project-Carminium?label=%E3%83%A9%E3%82%A4%E3%82%BB%E3%83%B3%E3%82%B9&style=for-the-badge)](https://github.com/Seirai-Haraguchi/Project-Carminium)
[![ダウンロード](https://img.shields.io/github/downloads/Seirai-Haraguchi/Project-Carminium/total.svg?label=%E3%83%80%E3%82%A6%E3%83%B3%E3%83%AD%E3%83%BC%E3%83%89&color=darkgreen&style=for-the-badge)](https://github.com/Seirai-Haraguchi/Project-Carminium/releases)

<p>
  <a href="README.md">简体中文</a> ·
  <a href="README.en.md">English</a> ·
  <b>日本語</b> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.ru.md">Русский</a>
</p>
</div>

## 概要

Project Carminium は、デザインと使いやすさを最優先にした音楽プレイヤーです。ローカルライブラリはもちろん、Subsonic / OpenSubsonic、WebDAV、SMB といったリモート音源にも対応しています。歌詞は複数のオンライン歌詞データベースから自動でマッチングし、気に入らなければ再生中ページでソースを切り替えるだけです。

### ダウンロード

- 最新版は [Release ページ](https://github.com/Seirai-Haraguchi/Project-Carminium/releases/latest) から：Windows ポータブル版 `.exe`（解凍してそのまま使えます）、Linux `.deb` / `.AppImage`（x64）
- いち早く試したい場合は [Nightly ビルド](https://github.com/Seirai-Haraguchi/Project-Carminium/actions/workflows/nightly.yml) で毎日の自動ビルドをどうぞ（先に言っておきますが、あまり安定していません）

### 再生できる音楽フォーマット

ほとんどの形式、というかほぼ全部再生できます。（どうしても再生できないものがあれば、Issue を立ててください）

## スクリーンショット
_このスクリーンショットは 2026 年 12 月 13 日に撮影したもので、最新の Release とは少し異なる場合があります。_
| おすすめ画面 | 再生中画面 |
|---|---|
| ![](docs/discover.ja.png) | ![](docs/nowplaying.ja.png) |
| アーティスト画面 | アルバム画面 |
| ![](docs/artist.ja.png) | ![](docs/album.ja.png) |

## ライセンス

本プロジェクトは [LGPL-3.0-or-later](https://www.gnu.org/licenses/lgpl-3.0.html) ライセンスで公開されています。詳しくは [LICENSE](LICENSE) ファイルを参照してください。

### 謝辞

- [miniaudio](https://github.com/mackron/miniaudio) — MIT / Public Domain
- [SoundTouch](https://gitlab.com/soundtouch/soundtouch) — LGPL-2.1
- [FFmpeg](https://ffmpeg.org/) — LGPL-2.1+ / GPL-2.0+
- [Material Design 3](https://m3.material.io/) — デザインガイドライン（Apache 2.0）

## Star 履歴

<a href="https://www.star-history.com/#stars=Seirai-Haraguchi/Project-Carminium&date=all">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=Seirai-Haraguchi/Project-Carminium&type=Date&theme=dark" />
  <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=Seirai-Haraguchi/Project-Carminium&type=Date" />
  <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=Seirai-Haraguchi/Project-Carminium&type=Date" />
</picture>
</a>
