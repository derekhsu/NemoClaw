<!-- SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved. -->
<!-- SPDX-License-Identifier: Apache-2.0 -->

# Hermes Tools 映像 — Fork 設計與使用說明

> **日期**: 2026-11-17
> **Fork**: `derekhsu/NemoClaw`
> **Issue**: [#74](https://github.com/derekhsu/NemoClaw/issues/74)、[#79](https://github.com/derekhsu/NemoClaw/issues/79)、[#82](https://github.com/derekhsu/NemoClaw/issues/82)、[#83](https://github.com/derekhsu/NemoClaw/issues/83)
> **狀態**:
>
> - `2026.11.13` base:`tools.1` 已發布並在 OpenShell 0.1.7 sandbox 驗收。第二階段(`tools.2` 起)開啟 Hermes browser 工具。`tools.2` 的 Dashboard 拿不到模型設定,`tools.3` 修正(#79)。`tools.4` 沒有發布。讓沒有 `config.yaml` 的具名 profile 也使用內建 browser 工具的修正(#83)收錄在 `openshell01x-hermes-0.21.3-2026.11.25-tools.1`。
> - `2026.12.11` base:API profile 開啟 browser 所需的 launcher 修改與 Chromium 設定目錄(#82)收錄在 `openshell01x-hermes-0.21.3-2026.12.11-tools.2`(2026-12-15 發布);`2026.12.11-tools.1` 沒有這項修正。`tools.2` 在 OpenShell 0.1.7 sandbox 以 arm64 驗收,amd64 沒有實機測試;開頁與讀取頁面已驗收,截圖等其他 browser 工具尚未測試(見第 6 節)。
> - `n` 依 base tag 各自從 1 計算。本文其他處的 `tools.2`、`tools.3`、`tools.4` 都指 `2026.11.13` base 的發布。

## 1. 摘要

Hermes tools 映像是從已發布的 Hermes 映像(OpenShell 0.1.x)衍生的映像。
它預先安裝與 OpenClaw tools 映像相同的文件、PDF/OCR、影音、瀏覽器與 workspace 工具。
agent 在 sandbox 內處理這些工作時,不需要在執行期間下載套件。

| 項目 | Hermes 映像 | Hermes tools 映像 |
|------|-------------|-------------------|
| 來源 | `agents/hermes-01x/Dockerfile.base` + `Dockerfile` | `agents/hermes-01x/Dockerfile.tools`,以 Hermes 映像為 base |
| Hermes 版本 | 由建置時的 pin 決定 | 與 base 相同,不升級 |
| 執行設定 | — | `User`、`Entrypoint`、`Cmd`、`WorkingDir`、`Env`、`Healthcheck` 與 base 完全相同 |
| 額外工具 | 無 | 與 OpenClaw tools 映像相同,清單見 [OpenClaw tools 映像說明](2026-10-31-openclaw-tools-image.md) 第 3 節 |
| layer 數 | base 的 layer 數 | base 加 8;發布前上限 115 |

目前的 base 是 `docker.io/derekhsu/openshell-hermes:openshell01x-hermes-0.21.3-2026.12.11`,
index digest 為 `sha256:0754ef3e2680f5d6641d1f4d3ff7e97c0c7f25280c04a9eb084d42642eafd192`。
`agents/hermes-01x/Dockerfile.tools` 的 `BASE_IMAGE` 同時寫出 tag 與 digest;建置以 digest 為準,tag 用來產生發布 tag。

`2026.11.25` base 不能安裝 Debian trixie-security 目前提供的 LibreOffice `4:26.8.3.1-0+deb13u1`:它需要 `libexpat1 (>= 2.9.0)`,但這個 base 的受控套件是 `libexpat1 2.8.3-1`,tools 映像的 apt 步驟因此失敗(#92)。
Issue #95 讓 Hermes 0.1.x base(`agents/hermes-01x/Dockerfile.base`)改裝 `libexpat1 2.9.0-1~deb13u1`,也就是 OpenClaw base 已審過的同一個檔案,並使用 Hermes 0.1.x 專用的受控套件 profile `hermes-01x`。
OpenShell 0.0.x 的 Hermes 與 Deep Agents Code base 仍是 `2.8.3-1`。
`openshell01x-hermes-0.21.3-2026.12.7` 是 #95 之後發布的 Hermes 映像。
`openshell01x-hermes-0.21.3-2026.12.8` 再加上 #111 的 sandbox nproc 上限 8192(原為 512),以它為 base 的 `2026.12.8-tools.1` 已發布。
`openshell01x-hermes-0.21.3-2026.12.11` 改帶 glibc `2.41-12+deb13u6`(#119)。Debian 發布 `deb13u6` 後,套件庫不再提供 `deb13u5` 的 `libc6-dev`,`2026.12.8` 因此無法再用來建置 tools 映像。`Dockerfile.tools` 的 `BASE_IMAGE` 已改用 `2026.12.11`。以它為 base 的 tools 映像已發布兩版:`2026.12.11-tools.1`(2026-12-12)不含 #82 的修正,API profile 沒有開 browser 所需的 launcher 修改與 Chromium 設定目錄;`2026.12.11-tools.2`(2026-12-15)含 #82 的修正。兩版的 tag、digest 與 run 見 [OpenClaw tools 映像說明](2026-10-31-openclaw-tools-image.md) 第 7.5 節。
以 `2026.12.7` 為 base 的 `2026.12.7-tools.1` 不含這項修正,nproc 仍是 512。

只提供 OpenShell 0.1.x 版本。OpenShell 0.0.x 的 Hermes 映像(`agents/hermes/`)預定淘汰,不提供 tools 映像。

這是本 fork 的功能,不是 NVIDIA 官方支援的產品。
既有部署不會自動改用 tools 映像;部署端必須明確選用。

## 2. 與 OpenClaw tools 映像的差異

套件清單、下載檔案與 fixture 都與 OpenClaw tools 映像共用,放在 `tools/openclaw-tools-image/`。
修改那裡的清單會同時影響兩個映像,兩個 verify workflow 都會執行。

| 項目 | OpenClaw tools 映像 | Hermes tools 映像 |
|------|---------------------|-------------------|
| Python 套件 | 系統 Python,`python3` 即可使用 | 系統 Python,要用 `/usr/bin/python3`(見 3.1 節) |
| himalaya | 執行檔與 v2 skill | 只有執行檔,沒有 skill |
| 瀏覽器工具設定 | 0.1.x 映像在 `openclaw.json` 開啟 browser 工具 | `config.yaml` 設 `browser.backend: "off"`,Chromium 參數放在 `/etc/chromium.d`(見 3.3 節) |

## 3. 使用方式

### 3.1 Python

映像的 `PATH` 把 `/opt/hermes/.venv/bin` 放在 `/usr/bin` 前面,Hermes terminal 也保留這個順序。
所以 `python3` 是 Hermes 自己的 virtual environment,看不到 tools 的 Python 套件。

tools 的 Python 套件裝在系統 Python,請用完整路徑執行:

```bash
/usr/bin/python3 -c 'import openpyxl, pdfplumber, pytesseract'
/usr/bin/python3 -m markitdown file.pptx
```

這樣設計的原因:

- 改 `PATH` 會讓映像的 `Env` 與 base 不同,也會讓 Hermes 本身改用系統 Python。
- 把套件裝進 Hermes 的 virtual environment,會與 Hermes 鎖定的 `anthropic`、`mcp`、`pyyaml` 等版本衝突。

fixture 的 `hermes_python` 檢查會確認 `python3` 仍是 Hermes 的 virtual environment,而且 tools 套件沒有裝進去。

### 3.2 其他工具

Node.js 套件、LibreOffice、officecli、OCR、pandoc、ImageMagick、ffmpeg、pnpm、p5.js 的位置與用法,
與 [OpenClaw tools 映像說明](2026-10-31-openclaw-tools-image.md) 第 4 節相同。

### 3.3 瀏覽器

映像包含 Debian Chromium(`/usr/lib/chromium/chromium`)與 Playwright 的 headless shell。
從 `tools.2` 起,Hermes 的 browser 工具(`browser_navigate`、`browser_snapshot`、`browser_click` 等)透過 base 映像中鎖定版本的 `agent-browser` 操作這個 Chromium,執行期間不下載任何套件。

| 設定 | 位置 | 原因 |
|------|------|------|
| `browser.backend: "off"` | `/sandbox/.hermes/config.yaml`;`tools.3` 起也寫進 managed policy `/usr/local/share/nemoclaw/hermes-managed-policy.json`,並列入受管路徑;`tools.4` 起 Hermes 原始碼的預設值也是 `off`(見下方說明) | 沒有設定時,只要 `PATH` 上有 `uvx`,Hermes 就改用 Browser Use CLI:模型只拿到 `browser_exec`,第一次使用時以 `uvx browser-use` 從 PyPI 下載未鎖版本的套件。`off` 讓 Hermes 使用內建的 browser 工具 |
| `--no-sandbox --no-zygote --disable-gpu` | `/etc/chromium.d/nemoclaw-openshell` | agent-browser 啟動 `/usr/bin/chromium`,這個 Debian 包裝腳本會讀 `/etc/chromium.d` 的參數再執行 `/usr/lib/chromium/chromium`。OpenShell 的 seccomp 不允許 Chromium 自己的 sandbox 與 zygote 建立 user namespace,沒有這些參數時 Chromium 會立刻結束(`CDP response channel closed`)。Hermes Agent v0.21.3 只在 root 或 Docker 下才會自己加 `--no-sandbox`(`tools/browser_tool_session.py`)。同一個檔案在 `HOME` 不能寫入時另設 `CHROME_CONFIG_HOME`(見 3.4 節) |

Dashboard 使用自己的 profile `dashboard-home`。sandbox 每次啟動時,`start.sh` 會以 `seed-hermes-dashboard-config.py` 把 gateway `config.yaml` 的模型設定與受管路徑複製到這個 profile;gateway 設定中每個受管區段必須與 managed policy 完全相同,否則整份不複製。`tools.2` 只改了 `config.yaml`,`browser` 區段因此與 policy 不同,Dashboard 的 CHAT 與 Models 頁沒有模型(`No inference provider configured`)。`tools.3` 同時更新 policy,Dashboard 也拿到模型與 `browser.backend: "off"`。

修改 `config.yaml` 後,建置步驟以 base 映像相同的方式重算 `/etc/nemoclaw/hermes.config-hash`(與 `/sandbox/.hermes/.config-hash`),Hermes 啟動時的設定完整性檢查因此仍會通過。MCP 設定沒有改變,MCP digest 維持原值。接著以 sandbox 使用者重跑 base 映像建置時的 dashboard policy 檢查:同步腳本必須接受 gateway 設定,產生的 Dashboard 設定要有 `model:`,每個受管路徑(包含 `browser.backend`)都要與 policy 相同。

具名 profile(`hermes profile create` 建立)沒有 `config.yaml`。Hermes 的 `get_browser_backend()`(`tools/browser_use_cli.py`)直接讀 profile 的 `config.yaml`,不合併 `DEFAULT_CONFIG`,所以 `tools.2` 與 `tools.3` 的這類 profile 讀到空值,又因 `PATH` 上有 `uvx` 而改用 Browser Use CLI。`tools.4` 起,`configure-tools-browser.py` 多接收 Hermes 原始碼目錄(`/opt/hermes`),並修改兩個檔案:

- `tools/browser_use_cli.py`:沒有 `browser.backend` 時讀成 `off`。
- `hermes_cli/config_defaults.py`:`DEFAULT_CONFIG` 的 `browser.backend` 預設值改為 `off`。合併 `DEFAULT_CONFIG` 的程式(例如 `load_config_readonly()` 與 `profile-policy` 檢查)因此也讀到 `off`。web backend 的預設值不變。

每項修改只取代一行完全相符的內容;該行不存在或已被修改時,腳本失敗。腳本先檢查所有檔案,再寫入任何檔案。profile 自己設定了 `browser.backend` 時(包含明確設成 `""` 或 `browser-use`),保留該值。

建置步驟在執行腳本前以 `sha256sum -c` 比對這兩個檔案與 `Dockerfile.tools` 記錄的 hash(`BASE_IMAGE` 中這兩個檔案的 hash),不符時建置失敗;執行後以 `py_compile` 重新產生這兩個 module 的 bytecode。Dashboard policy 檢查之後,建置步驟建立具名 profile `nemoclaw-policy-probe`,確認它沒有 `config.yaml`,接著執行 base 映像的 `profile-policy` 檢查(每個受管路徑,包含 `browser.backend`),並確認 `get_browser_backend()` 為 `off`、不是 Browser Use CLI 模式。

建置步驟以 root 執行 Hermes 程序時,Hermes 的 `ensure_hermes_home()` 會把 `HERMES_HOME` 與 `cron/` 改成 `0700`,除非它判斷自己在容器內。建置步驟不符合它的判斷條件,所以讀 `/sandbox/.hermes` 的步驟設定 `HERMES_CONTAINER=1`,與 base 映像的 cron 檢查相同。`openshell01x-hermes-0.21.3-2026.11.25-tools.1` 沒有這項設定:`cron/` 變成 `0700 gateway:sandbox`,以 sandbox 使用者執行的 Hermes gateway 無法使用 cron(#90)。建置步驟檢查:

- 第一個 Hermes 程序之前與最後一個之後,`/sandbox/.hermes` 下每個目錄的 owner、group 與 mode 相同。
- `/sandbox/.hermes` 是 `sandbox:sandbox 3770`。
- `cron/` 是 `gateway:sandbox 2770`。

任一項不符時建置失敗。

Hermes Agent v0.21.3 以本機 Chromium 執行時不做私有位址檢查(`tools/browser_tool.py` 的 `_url_policy_error`),所以 OpenShell policy DNS 回傳的 `198.18.0.0/15` 合成 IP 不會被擋;雲端 metadata 位址(例如 `169.254.169.254`)仍一律拒絕。這點與 OpenClaw 不同,不需要設定 SSRF 例外。

要讓瀏覽器開網站,sandbox 的 network policy(由 ClawShell 管理)需要一條規則:

- binary:`/usr/lib/chromium/chromium`(Python Playwright 另需 `/usr/local/share/nemoclaw-tools/ms-playwright/*/*/chrome-headless-shell`)。
- endpoint:要開的網站,例如 `example.com` 的 443,設 `tls: skip`。OpenShell 檢查 TLS 時會用自己的 CA 重新簽發憑證,Chromium 不信任,會出現 `ERR_CERT_AUTHORITY_INVALID`。

沒有規則的網站會得到 `net::ERR_NETWORK_ACCESS_DENIED`。

關閉 Chromium 自己的 sandbox 代表:網頁的 renderer 被攻破時,攻擊者取得的是 sandbox 使用者(uid 998)在這個 sandbox 內的權限。外層仍由 OpenShell 的 seccomp、Landlock、`no_new_privs` 與 network policy 隔離。API profile 預設沒有 browser 工具;sandbox 管理者開啟後,API 的 Chromium 也在 API 的 Landlock 範圍內執行(見 3.4 節)。

`tools.1` 沒有這兩項設定:映像有 `uvx`,Hermes 因此走 Browser Use CLI,模型拿到的是 `browser_exec`,第一次使用時要以 `uvx browser-use` 從 PyPI 下載套件;即使改用內建 browser 工具,Chromium 沒有上述參數也無法啟動。需要 browser 工具時請改用 `2026.11.13-tools.2` 以後的版本。`2026.12.11-tools.1` 的 API profile 不能開 browser(缺少 3.4 節的 launcher 修改與 Chromium 設定目錄),請用 `2026.12.11-tools.2`。

### 3.4 API profile 的工具

ClawShell API 對話使用 Hermes 的 API profile(`/p/api`,`HERMES_HOME` 為 `/sandbox/.hermes-api/profiles/api`)。Hermes 只開啟 API profile `config.yaml` 中 `platform_toolsets.api_server` 列出的工具:

- 預設是 `file` 與 `skills`;ClawShell 註冊上傳工具後再加上 `mcp-sandbox-file-uploader`。
- sandbox 管理者可以透過 ClawShell 在這份清單加入其他工具,例如 `browser`。ClawShell 以 `hermes-api-profile.py write-config` 寫入設定;API runtime 偵測到設定變更後重啟 API gateway,新設定隨之生效。開啟哪些工具由管理者負責。
- API profile 不能修改自己的設定:API 程序在 Landlock 下執行,`HERMES_HOME` 頂層(包含 `config.yaml` 與 `.env`)只能讀;預設 profile 的 `/sandbox/.hermes` 完全不能讀寫。

舊的 API 工具政策 `clawshell-api-minimal-v1` 把 `terminal`、`browser` 等列在 `deny`。這份清單表示「預設關閉」,沒有程式依它拒絕工具。它只存在 OpenShell 0.0.x 的 API profile:guard 把政策內容與 hash 封存在 profile 中,改動任何位元組都會讓既有 profile 的檢查失敗,所以政策內容與版本不變。OpenShell 0.1.x 的 API profile 沒有這份政策檔。

API 程序的 Landlock(`hermes-api-landlock-exec.py`)逐項開放 `/etc`,原本沒有 `/etc/chromium.d`。管理者替 API 開啟 browser 後,Debian 的 `/usr/bin/chromium` 包裝腳本讀不到 3.3 節的參數,包裝腳本以 exit code 2 結束(`cannot open /etc/chromium.d/*`),Chromium 沒有啟動。tools 映像在建置時以 `patch-tools-api-landlock.py` 修改 launcher(#82):

- 只接受 `BASE_IMAGE` 中 launcher 的 SHA-256,結果也必須符合記錄的 SHA-256;任一不符時建置失敗,檔案不變。
- 只把 `/etc/chromium.d` 加入唯讀清單,不加其他路徑。
- 修改後 launcher 仍是 `root:root 0444`,建置步驟會檢查。
- 標準 Hermes 映像的 launcher 不變。

更新 `BASE_IMAGE` 時,若新 base 的 launcher 不同,維護者必須先確認修改仍適用,再更新 `patch-tools-api-landlock.py` 的 `BASE_SHA256` 與 `PATCHED_SHA256`。

放行 `/etc/chromium.d` 後,Chromium 仍會結束(`chrome_crashpad_handler: --database is required`)。Chromium 的 crash 資料庫放在預設設定目錄 `$HOME/.config/chromium` 下,即使指定 `--user-data-dir` 也一樣;不指定 `--user-data-dir` 的 headless Chromium 也在這裡建立 profile。API 的 `HOME` 頂層只能讀,建不出 `.config`。實測 `--disable-crash-reporter`、`--disable-breakpad` 與 `--crash-dumps-dir` 都無法避開。`BREAKPAD_DUMP_LOCATION` 在不帶 `--user-data-dir` 時仍失敗,`CHROME_CONFIG_HOME` 帶與不帶都成功。

tools 映像的 `/etc/chromium.d/nemoclaw-openshell` 來自 `agents/hermes-01x/chromium-openshell.sh`(#82)。除了 3.3 節的參數,它還會:

- 以 `mktemp -d` 在 `HOME`(已有 `.config` 時在 `.config`)試建目錄後立刻刪除,判斷能否寫入。Landlock 下 `[ -w "$HOME" ]` 會把唯讀的 `HOME` 判為可寫,所以不用它。
- 不能寫入時,每次啟動以 `mktemp -d` 建立一個新的 `0700` 目錄,依序嘗試 `TMPDIR`、`$HOME/tmp`、`$HOME/.cache`、`/tmp`,並設為 `CHROME_CONFIG_HOME`。API 的 `TMPDIR` 是 API home 的 `tmp/`,Landlock 本來就允許寫入,所以 Landlock 規則不變。目錄名稱是隨機的,預先放好的符號連結不會被使用;同時執行的 Chromium 各用自己的目錄。
- 呼叫者已設定 `CHROME_CONFIG_HOME` 或 `XDG_CONFIG_HOME` 時不改變。
- `CHROME_CONFIG_HOME` 只影響 Chromium,不影響其他讀 `XDG_CONFIG_HOME` 的程式。

`HOME` 可以寫入時(例如預設 profile 的 `/sandbox`),這個檔案只設定 3.3 節的參數,不設定 `CHROME_CONFIG_HOME`,Chromium 仍使用 `$HOME/.config/chromium`。

已知限制:

- 每次啟動都會在 API 的 `tmp/` 留下一個 `chromium-config.*` 目錄,實測關閉後每個約 4 KB,只有 `chromium` 子目錄;Chromium 執行中為 0。包裝腳本最後以 `exec` 執行 Chromium,無法在結束時清除,目前也沒有其他程式清除。日後若要清理,必須不跟隨符號連結。
- 這個檔案本身不在 `HOME` 留下任何檔案。但如果 sandbox 管理者或其他程序在 API 的 Landlock launcher 之外、以 API home 當 `HOME` 執行 Chromium,`HOME` 可以寫入,Chromium 會自己建立 `.config`,`hermes-api-profile.py verify` 會回報多出的頂層項目。API runtime 與 ClawShell 都經由 launcher 啟動 API 程序,所以一般使用不會發生。

API 的 Chromium 仍受 sandbox 的 network policy 限制,policy 沒有放行的網站會被擋;Hermes 也一律拒絕雲端 metadata 位址(例如 `169.254.169.254`)。開網站同樣需要 3.3 節的 `tls: skip` 規則。

## 4. 驗證

`Images / Hermes Tools Verify`(`.github/workflows/hermes-tools-image-verify.yaml`)在 amd64 與 arm64 原生 runner 上執行,不推送映像:

| 步驟 | 內容 |
|------|------|
| `check-image.sh ... hermes` | 執行設定、`hermes --version` 與 base 相同;新增的 setuid、setgid 或 file capability 檔案必須列在 `tools/openclaw-tools-image/privileged-files-added.txt`;`/sandbox/.hermes` 下每個目錄的 owner、group 與 mode 與 base 相同,tools layer 也不新增目錄 |
| `check-tools-start.sh` | base 與 tools 映像以相同限制啟動(無網路、`--cap-drop ALL`、`no-new-privileges`),容器狀態、啟動輸出、`/tmp/nemoclaw-start.log` 與 process 清單必須相同 |
| `run-fixtures.sh ... hermes` | 以 sandbox 使用者、唯讀 root、無 capability、無網路執行共用 fixture;OpenClaw 專屬的 `himalaya_skill_override` 與 `browser_config` 記為 `SKIP`,`himalaya_journey` 略過 skill 檢查。`hermes_browser_backend` 確認 `browser.backend` 為 `off`、設定 hash 相符、Hermes 提供內建 browser 工具;`hermes_dashboard_seed` 以映像內的 policy 與 `config.yaml` 執行 Dashboard 設定同步,產生的設定要有模型,`browser.backend` 為 `off`;`agent_browser` 不帶任何 agent-browser 設定開頁,並確認 Chromium 帶著 `/etc/chromium.d` 的參數執行;`chromium_readonly_home` 以 `0500` 的 `HOME` 執行 `/usr/bin/chromium --headless=new --dump-dom`,帶與不帶 `--user-data-dir` 都要成功,`HOME` 沒有 `.config`,`TMPDIR` 下有兩個 `0700` 的 `chromium-config.*`。這個 fixture 不在 Landlock 下執行,Landlock 下的行為見第 6 節實機驗收;`hermes_profile_browser` 建立沒有 `config.yaml` 的具名 profile,並把記錄呼叫的 `uvx` 放在 `PATH` 最前面,確認 `browser.backend` 為 `off`、不是 Browser Use CLI 模式、browser 工具組有 `browser_navigate` 與 `browser_snapshot` 而沒有 `browser_exec`,再以 `browser_navigate` 開啟本機檔案頁面並檢查 snapshot;`uvx` 被呼叫時失敗 |
| Trivy | tools layer 不得新增可修正的 CRITICAL 或 HIGH 弱點 |

`check-tools-start.sh` 用一般 Docker 執行,只涵蓋映像自己的啟動設定。
gateway 與 API runtime 由 OpenShell 啟動,要在 OpenShell 0.1.7 sandbox 中驗收(見第 6 節)。

## 5. 發布與選用

在 GitHub Actions 手動執行 `Images / Hermes Tools OpenShell 0.1.x`(`.github/workflows/hermes-01x-tools-image.yaml`),
從 `feat/image-only-cli` 分支執行,輸入 tools 發布編號 `n`。

- tag 是 `<base tag>-tools.<n>`,例如 `openshell01x-hermes-0.21.3-2026.11.13-tools.1`,另有 `-amd64` 與 `-arm64` tag。
- 推送到 `docker.io/derekhsu/openshell-hermes`,不寫入 base 映像的 tag。
- 每個架構通過第 4 節的檢查後,才以 digest 推送該架構的映像。兩個架構都通過後才寫入 tag。
- 任一架構失敗時不寫入 tag;已推送但沒有 tag 的 digest 會列在 workflow summary。
- 發布前檢查 layer 數不超過 115(#70)。

`scripts/hermes-tools-image-release.sh` 檢查發布規則,`test/hermes-tools-image-release.test.ts` 測試這些規則:

- 只在 `derekhsu/NemoClaw` 的 `feat/image-only-cli` 分支執行。
- `BASE_IMAGE` 必須是 `docker.io/derekhsu/openshell-hermes` 的 `openshell01x-hermes-*` tag,並以 digest 固定。
- tag 已存在時拒絕,不覆寫。

更新 base:Hermes 映像發布新版後,把新的 tag 與 index digest 寫進 `Dockerfile.tools` 的 `BASE_IMAGE`,合併後再發布 tools 映像,`n` 從 1 開始。更新 `BASE_IMAGE` 時,維護者必須先確認 `configure-tools-browser.py` 的兩項修改仍適用於新 base 的 `tools/browser_use_cli.py` 與 `hermes_cli/config_defaults.py`,再更新 `Dockerfile.tools` 中這兩個檔案的 hash。新 base 的 API launcher(`hermes-api-landlock-exec.py`)不同時,也要依 3.4 節更新 `patch-tools-api-landlock.py` 的兩個 hash。hash 不符時建置失敗。

部署端(例如 ClawShell)要以 digest 選用 tools 映像。

## 6. 安全考量與尚未完成的驗收

- **新增的特權檔案**:LibreOffice 的相依套件帶入 `dbus-daemon-launch-helper`(setuid)與 `gst-ptp-helper`(file capability)。process 設定 `no_new_privs` 時兩者都不會取得額外權限;fixture 與啟動比對都在這個條件下執行,OpenShell sandbox 內的 process 也實測為 `NoNewPrivs: 1`(見下方實機驗收)。其他新增的特權檔案會讓 `check-image.sh` 失敗。
- **API profile**:API profile 預設只有 `file`、`skills` 與註冊後的上傳工具,新工具預設只在預設 profile 使用。sandbox 管理者可以替 API profile 開啟其他工具(見 3.4 節);開啟後這些工具在 API 的 Landlock 範圍內執行,API 仍不能修改自己的設定。API profile 的 `config.yaml` 由 managed policy 的受管區段產生,`tools.3` 起 `browser` 區段也帶有 `backend: "off"`,所以開啟 browser 時使用內建 browser 工具。
- **API profile 的 browser 實機驗收(#82)**:以發布的 `openshell01x-hermes-0.21.3-2026.12.11-tools.2`(index digest `sha256:543443a3989fed3258b94e6a66306c28c33204edf08bd141a739f68b426e3a74`)在 OpenShell 0.1.7、Podman、arm64 的 sandbox 驗收。範圍分兩欄:
  - 純 digest:sandbox 直接用發布的映像建立。這個映像沒有 Dashboard,也沒有 ClawShell 的 API profile 管理程式,所以管理者開關工具與 Dashboard 的項目無法測試。
  - overlay:同一個 digest 加上 ClawShell 的 `runtime/hermes-01x` overlay,建成本機映像(沒有推送)。overlay 加入 Dashboard 與管理程式,沒有覆蓋 launcher 與 `/etc/chromium.d/nemoclaw-openshell`。

  | 項目 | 純 digest | overlay |
  |------|-----------|---------|
  | API 預設沒有 `browser` 與 `terminal` | 通過 | 通過(工具只有 `file`、`skills` 與上傳工具) |
  | 管理者以 `write-config` 加入 `browser`,API gateway 自動重啟 | 無法測試 | 通過(三次切換,API gateway 的 PID 每次都換新,Dashboard 的 gateway 不變) |
  | policy 放行網站並設 `tls: skip`,API 開頁成功 | 無法測試 | 通過(頁面文字為 "Example Domain") |
  | 未放行的網站與 `169.254.169.254` 被擋 | 無法測試 | 通過(`ERR_NETWORK_ACCESS_DENIED`;metadata 位址由 Hermes 拒絕) |
  | 兩個並行請求各用不同的 `0700` 設定目錄,API home 沒有 `.config`,`hermes-api-profile.py verify` 通過 | 無法測試 | 通過(兩個請求新增兩個不同的目錄) |
  | 管理者暫時開 `terminal`:API 以 `O_WRONLY` 開 `config.yaml`、以 `O_RDONLY` 開 `/sandbox/.hermes/.env`(`O_NOFOLLOW`,只開檔不讀寫);`config.yaml` 的 SHA-256 不變 | 無法測試 | 通過(兩者都是 `EACCES`,SHA-256 前後相同) |
  | Dashboard CHAT 可以對話 | 無法測試 | 通過 |
  | 一般 API 對話 | 通過 | 通過 |
  | `/etc/chromium.d/nemoclaw-openshell` 與 launcher 的 SHA-256 與權限和 PR #136(`f3f3a60de4`)的內容相符 | 通過 | 通過 |

  - 檔案檢查結果:`/etc/chromium.d/nemoclaw-openshell` 是 `root:root 0644`,與 `chromium-openshell.sh` 的內容相同;`hermes-api-landlock-exec.py` 是 `root:root 0444`,純 digest 與 overlay 的 SHA-256 相同。映像的 `org.opencontainers.image.revision` 是 `f3f3a60de489`。
  - 驗收完成後,管理者關閉 `terminal` 與 `browser`,API 工具回到 `file`、`skills` 與上傳工具,`browser_navigate` 無法使用,`verify` 仍通過。
  - 沒有放行的網站會被擋;沒有 `tls: skip` 時,放行的網站會得到 `ERR_CERT_AUTHORITY_INVALID`(3.3 節;這項是以 `tools.1` 加兩項修改的本機候選映像測得,發布的 `tools.2` 沒有重測)。
  - 只測試開頁與讀取頁面;截圖等其他 browser 工具沒有測試。
  - amd64 沒有實機測試(驗收用的 VM 是 arm64)。amd64 映像的建置、檢查與 Trivy 掃描在 CI 通過。
  - 每個 browser 啟動都會在 API 的 `tmp/` 留下一個 `chromium-config.*` 目錄,驗收期間累積 12 個,全部是 `0700`(3.4 節的已知限制)。
- **沒有 `config.yaml` 的具名 profile**:`tools.2` 與 `tools.3` 中,這類 profile 的 `browser.backend` 是未設定,Hermes 改用 Browser Use CLI;base 映像的 `profile-policy` 檢查若在這兩版重跑,會因此不通過。`tools.4` 起,Hermes 原始碼的預設值是 `off`(見 3.3 節),建置步驟在 tools 映像重跑 `profile-policy` 檢查,fixture 的 `hermes_profile_browser` 也確認不會呼叫 `uvx`。profile 自己設定的 `browser.backend` 仍然優先,設成 `""` 或 `browser-use` 時 Hermes 仍會改用 Browser Use CLI。base 映像(`openshell-hermes`)沒有這項修改。
- **base 的安全檢查**:Hermes base 沒有 tmux,`2026.11.25` base 的受控 expat 版本(`libexpat1=2.8.3-1`)也與 OpenClaw base(2.9.0)不同,所以 `base_security_checks` 只對 OpenClaw 檢查這兩項;Hermes 的 expat 版本由 `controlled_packages` 依 base 的 `security-packages.txt` 檢查。#95 之後的 Hermes base 改用 `2.9.0-1~deb13u1`。
- **實機驗收**(`tools.1`,OpenShell 0.1.7、Podman、arm64,經 ClawShell 建立):sandbox 到 `running`,API 對話與 `upload_file` 上傳下載正常;`nemoclaw-start`、Hermes gateway、API runtime 與 MCP supervisor 的 `NoNewPrivs` 皆為 1;4 個 LibreOffice 同時轉檔時 sandbox 內 process 峰值 31(#32 的上限 512)。
