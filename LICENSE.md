# Licensing

Oysterun Core uses a dual-area open-source license structure to respect upstream
licensing while keeping Oysterun-authored core code permissive:

## 1. Web Chat UI (`dev/client/web-chat/`) — GNU AGPL-3.0

The web chat interface in `dev/client/web-chat/` contains code derived from
[Cinny](https://github.com/cinnyapp/cinny) and is licensed under the
**GNU Affero General Public License v3.0 (AGPL-3.0)**, in accordance with the
license notices preserved in `dev/client/web-chat/LICENSE` and its source tree.
The root MIT license below does not override AGPL-3.0 or other third-party
notices in `dev/client/web-chat/` or dependencies.

## 2. Oysterun-Authored Core Code — MIT License

All other Oysterun-authored code in this repository (including `bin/`,
`host-service/`, `dev/client/connectivity/`, `dev/client/web/`,
`dev/client/session-data/`, `dev/client/notifications/`, `skills/`,
`static/site_source/`, and `tool_scripts/`) is licensed under the **MIT License**:

Copyright (c) 2026 Oysterun Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## 3. Closed-Source Operated Services Exclusion

**Oysterun Cloud** (`api.oysterun.com` backend services, OAuth/account
management, push relays, and billing/quota control plane) and **Oysterun
Managed Tunnel** (operated relay infrastructure) are **closed-source operated
services** and are **explicitly excluded from this open-source license**.
Nothing in this repository grants any license or rights to Oysterun Cloud or
Managed Tunnel backend source code, operational configurations, or hosted
service infrastructure.
