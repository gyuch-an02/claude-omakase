<p align="center">
  <img src="assets/banner.png" alt="Claude Omakase" width="720">
</p>

<p align="center">
  <strong>Claude 스킬을 골라 주는 스킬</strong>입니다.<br/>
  하는 일을 알려 주면 매일 갱신되는 수천 개의 카탈로그에서 맞는 스킬을 하나씩 권하고,<br/>
  승인하면 설치하며, 이미 설치한 스킬도 점검해 줍니다.
</p>

<p align="center"><a href="README.md">English</a></p>

<p align="center">
  <img src="assets/hero.gif" alt="하는 일로 문서와 채용을 고르고, 카드로 나온 스킬 가운데 면접 질문 스킬을 설치하는 화면" width="720">
</p>

## 설치 없이 먼저 써 보기

하는 일을 고르면 어울리는 스킬을 카드로 하나씩 보여 주고, 승인한 것만 설치합니다. 화면은 한국어로도 나옵니다.

```bash
npx claude-omakase@latest tui
```

터미널에서 실행합니다. Windows는 "명령 프롬프트", Mac은 "터미널" 앱을 열면 됩니다. [Node.js](https://nodejs.org/) 20.12 이상이 필요합니다. `npx`를 찾을 수 없다고 나오면 이 사이트에서 LTS 버전을 설치하고 터미널 창을 새로 여세요.

이미 설치한 스킬이 있다면 점검해 보세요.

```bash
npx claude-omakase@latest check
```

<p align="center">
  <img src="assets/check.gif" alt="check 명령이 스킬 11개를 읽고, 비밀번호 유출 위험이 있는 스킬 하나를 찾아내는 화면" width="760">
</p>

개인 스킬 폴더에 있는 모든 스킬의 파일을 읽고 계산서를 출력합니다. 스킬 설명이 차지하는 토큰, 확인이 필요한 스킬과 생길 수 있는 문제, 다음에 할 일 하나를 보여 줍니다.
파일을 바꾸지 않고, 외부로 보내는 정보도 없습니다. 화면에 나온 `free-seo-booster`는 시연용으로 만든 가짜 스킬입니다.
알려진 위험 패턴을 찾는 검사이므로, 아무것도 나오지 않았다고 해서 안전이 보장되지는 않습니다.

**2026년 12월에 skills.sh에서 스킬을 설치하셨나요?** JFrog가 그곳에서 [악성 스킬 약 1만 개](https://research.jfrog.com/post/leaderboardcoup-skills-sh-campaign-windows-infostealer/)를 발견했고, 상당수가 인기 스킬의 이름을 베꼈습니다. `check`는 이 악성 코드가 숨는 방식을 스킬 안의 `node_modules`까지 포함해 찾습니다. 실제 악성 파일이 아니라 무해한 모조 파일로 시험했습니다. 이 악성 코드는 한 번 실행되면 자신을 정상 파일로 바꿔 놓습니다. 그런 스킬을 실행한 적이 있다면 검사 결과가 깨끗하더라도 JFrog가 안내하는 조치를 따르세요.

## 설치

Claude Code와 Node.js 20.12 이상이 필요합니다. Claude Code에서 다음 두 줄을 한 줄씩 입력합니다.

```
/plugin marketplace add gyuch-an02/claude-omakase
/plugin install omakase@omakase
```

그다음 Claude Code를 다시 시작하면 준비가 끝납니다. Claude Desktop 등 다른 앱에서 쓰는 방법은 [영문 README](README.md#install)에 있습니다.

## 처음 사용하기

하는 일을 알려 주고 스킬을 물어보세요.

> 나는 초등학교 교사야. 어떤 스킬부터 설치하면 좋을까?

선택 창이 열리면 원하는 스킬만 고르세요. 고르지 않아도 됩니다. Claude Code에서는 설치한 스킬을 바로 쓸 수 있습니다. 목록에 보이지 않으면 `/reload-skills`를 입력하세요.

이런 말도 할 수 있습니다.

| 이렇게 말하면 | Claude가 하는 일 |
|---|---|
| "매주 금요일마다 회의록을 요약 메일로 정리해" | 이 일을 대신할 스킬을 찾아 하나를 권합니다 |
| "이거 스킬로 만들어 줘" | 함께 새 스킬을 만듭니다 |
| "내 스킬들 안전해?" | 개인 스킬의 파일을 검사하고 확인할 점을 알려 줍니다 |
| "humanizer 스킬 지워 줘" | 한 번 더 확인한 뒤 삭제합니다 |

한국어로 요청해도 영어로 설명된 스킬을 찾습니다.

터미널에서 `npx claude-omakase@latest tui`를 실행해도 됩니다. 처음에는 하는 일을 묻고 어울리는 스킬을 보여 주며, 고른 것만 설치합니다. 그 뒤로는 스킬을 점검, 추가, 업데이트, 삭제할 수 있습니다.

## Omakase 삭제

```
/plugin uninstall omakase@omakase
/plugin marketplace remove omakase
```

Omakase로 설치한 스킬은 그대로 남습니다. 스킬도 지우려면 먼저 터미널에서 `npx claude-omakase@latest tui`를 실행해 삭제하세요.

직접 만들거나 고친 스킬을 Omakase가 업데이트하거나 삭제할 때는 먼저 `~/.local/share/claude-omakase/backups/`에 사본을 저장합니다. 이 사본은 자동으로 지워지지 않습니다. 하나뿐인 사본일 수 있으니 남은 파일을 지우기 전에 다른 곳으로 옮기세요. 아래 명령은 사본을 `~/omakase-backups`로 옮긴 다음 Omakase의 데이터를 지웁니다. 옮기지 못하면 아무것도 지우지 않습니다.

```bash
{ [ ! -d ~/.local/share/claude-omakase/backups ] || mv ~/.local/share/claude-omakase/backups ~/omakase-backups; } &&
rm -rf ~/.config/claude-omakase ~/.local/share/claude-omakase ~/.cache/claude-omakase ~/.claude/omakase-state
```

직접 설치한 경우에 더 지울 것은 [영문 README](README.md#remove-omakase)에 있습니다.

## 직업별 첫 코스

| 사용자 | 먼저 권하는 스킬 |
|---|---|
| **직장인, 학생, 교사** | Anthropic의 Word·Excel·PowerPoint 스킬, PDF 스킬 |
| **법무** | 계약서 검토, 비밀유지계약서 확인, Word·PDF 파일 |
| **인사** | 면접 질문과 평가표, 채용 제안서, 인사 평가, Word 파일 |
| **회계, 재무** | 예산과 실적 차이 분석, 장부와 거래내역 대조, 재무제표, Excel 파일 |
| **영업, 고객 응대** | 영업: 고객 미팅 준비, 영업 메일, 통화 메모로 후속 메일 쓰기, 발표 자료<br/>고객 응대: 답변 쓰기, 문의 분류, 도움말 쓰기 |
| **서비스 기획** | 기획서, 로드맵, 사용자 인터뷰 정리, 발표 자료 |
| **마케팅, 디자인** | 마케팅: SNS 글, 홍보 문구, 콘텐츠 계획<br/>디자인: 웹 화면 디자인, 웹 디자인 점검, 색과 글꼴 테마 |
| **연구, 데이터 분석** | 연구: PubMed·arXiv 등 18곳을 검색하는 `paper-lookup`, 논문을 심사하듯 검토하는 `academic-paper-review`, 데이터 시각화<br/>데이터 분석: 데이터 시각화, Excel 파일, SQL 최적화 |
| **개발자** | 버그 원인 찾기, 깃 커밋 정리<br/>프론트엔드: 웹 화면 디자인과 웹 앱 테스트<br/>서버: Docker, Terraform, 배포 자동화<br/>보안: 코드 보안 강화와 점검 |

Claude의 선택 창에는 그 뒤에 공통 스킬도 나옵니다. 계획을 꼼꼼히 따져 묻는 **Grill Me**와 어려운 내용을 쉽게 설명하는 **Understand Anything**은 모두에게 권합니다. 반복하는 일을 스킬로 만드는 **Write a Skill**은 마케팅, 디자인, 연구, 데이터, 개발 직군에, 코드 리뷰용 **Quick Review**는 데이터와 개발 직군에 권합니다.

## 동작 방식

- 다음 경우에 맞는 스킬이 있는지 찾아 하나만 권합니다.
  - 같은 명령을 세 번 실행했을 때
  - 같은 문서를 세 번의 세션에서 고쳤을 때
  - 번호나 날짜가 붙은 파일을 세 개째 만들었을 때(예: `quiz3.txt`)
  - "매주 손으로 정리하고 있어"처럼 반복되는 일이라고 말했을 때
- 비슷한 부탁을 여러 번 하거나 코드 파일을 거듭 고치는 것은 자동으로 세지 않습니다. 필요하면 "이 일을 대신할 스킬 있어?"라고 물어보세요.
- 하는 일과 첫 스킬을 묻는 안내는 많아야 한 달에 한 번 나오고, 선택 창에 답하면 더 나오지 않습니다.
- 설치하기 전에 출처와 검증 여부를 알려 줍니다. 설치와 삭제는 승인을 받은 뒤에만 합니다.
- 30일 넘게 쓰지 않은 스킬은 정리할지 물어봅니다. 직접 만든 스킬은 건드리지 않습니다.
- 맞는 스킬이 없으면 작업에 맞춘 새 스킬을 함께 만듭니다.
- 계정이 필요 없고 사용 기록을 수집하지 않습니다. Omakase는 파일이나 대화 내용을 어디에도 보내지 않습니다. 인터넷은 공개 카탈로그와 승인한 스킬을 내려받을 때, 새 스킬에 적힌 패키지가 실제로 있는지 확인할 때만 씁니다. Claude에게 보여 준 내용은 Claude가 처리하며, 다른 사람이 만든 스킬은 실행될 때 인터넷에 접속할 수 있습니다.

자세한 설명은 [영문 README](README.md)와 [신뢰 정책](docs/TRUST.md)에 있습니다.
