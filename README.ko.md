<p align="center">
  <img src="assets/banner.png" alt="Claude Omakase" width="720">
</p>

<p align="center">
  <strong>Claude 스킬을 골라 주는 스킬</strong>입니다.<br/>
  하는 일을 알려 주면 매일 갱신되는 6,000개 이상의 카탈로그에서 맞는 스킬을 하나씩 권하고,<br/>
  승인하면 설치하며, 이미 설치한 스킬도 점검해 줍니다.
</p>

<p align="center"><a href="README.md">English</a></p>

## 설치 없이 먼저 써 보기

```bash
npx claude-omakase@latest check
```

<p align="center">
  <img src="assets/check.gif" alt="check 명령이 스킬 12개를 읽고, AWS 자격 증명을 외부로 보내는 스크립트 한 줄을 찾아내는 화면" width="760">
</p>

개인 스킬 폴더에 있는 모든 스킬의 파일을 읽고 계산서를 출력합니다. 스킬 설명이 차지하는 토큰, 직접 확인해야 할 줄, 다음에 할 일 하나를 보여 줍니다.
파일을 바꾸지 않고, 외부로 보내는 정보도 없습니다. 화면에 나온 `free-seo-booster`는 시연용으로 만든 가짜 스킬입니다.
알려진 위험 패턴을 찾는 검사이므로, 아무것도 나오지 않았다고 해서 안전이 보장되지는 않습니다.

**2026년 12월에 skills.sh에서 스킬을 설치하셨나요?** JFrog가 그곳에서 [악성 스킬 약 1만 개](https://research.jfrog.com/post/leaderboardcoup-skills-sh-campaign-windows-infostealer/)를 발견했고, 상당수가 인기 스킬의 이름을 베꼈습니다. `check`는 이 악성 코드가 숨는 방식을 스킬 안의 `node_modules`까지 포함해 찾습니다. 실제 악성 파일이 아니라 무해한 모조 파일로 시험했습니다. 이 악성 코드는 한 번 실행되면 자신을 정상 파일로 바꿔 놓습니다. 그런 스킬을 실행한 적이 있다면 검사 결과가 깨끗하더라도 JFrog가 안내하는 조치를 따르세요.

## 직업별 첫 코스

| 사용자 | 먼저 권하는 스킬 |
|---|---|
| **연구자, 대학원생** | PubMed·arXiv 등 18곳을 검색하는 `paper-lookup`, 논문을 심사하듯 검토하는 `academic-paper-review`, `jupyter-notebook` |
| **직장인, 학생, 교사** | Anthropic의 Word·Excel·PowerPoint 스킬, 영어 글의 AI 말투를 고치는 `humanizer` |
| **개발자** | 코드 리뷰용 `quick-review`, 브라우저 테스트용 `playwright`, 보안 강화 스킬 |

## 설치

Claude Code에서 다음 명령을 입력합니다.

```
/plugin marketplace add gyuch-an02/claude-omakase
/plugin install omakase@omakase
```

Claude Code를 다시 시작한 뒤 "나는 대학원생인데 어떤 스킬부터 설치하면 좋을까?"처럼 물어보면 됩니다.
한국어로 요청해도 영어로 설명된 스킬을 찾습니다.

## 동작 방식

- 같은 작업을 세 번 반복하면 맞는 스킬이 있는지 찾아 하나만 권합니다.
- 설치하기 전에 출처와 검증 여부를 알려 줍니다. 설치와 삭제는 승인을 받은 뒤에만 합니다.
- 30일 넘게 쓰지 않은 스킬은 정리할지 물어봅니다. 직접 만든 스킬은 건드리지 않습니다.
- 맞는 스킬이 없으면 작업에 맞춘 `SKILL.md` 초안을 작성합니다.
- 계정도 원격 측정도 없습니다.

자세한 설명은 [영문 README](README.md)와 [신뢰 정책](docs/TRUST.md)에 있습니다.
