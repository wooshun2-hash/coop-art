# 협동화 도안 제작기 (`coop.chubbyedu.com`)

이미지를 올리면 색칠 가능한 테두리선(윤곽선)만 깔끔하게 추출하고, 학급 인원수에 맞춰 A4 협동화 조각으로 분할·인쇄할 수 있는 **ChubbyEdu** 교실 도구입니다.

## 주요 기능

- **이미지 테두리선 자동 추출**
  - 4가지 추출 모드: **컬러링 도안(DoG)**, **정밀 윤곽선(Sobel)**, **일러스트 선따기(Adaptive Threshold)**, **포스터·실루엣**
  - 선 감도, 부드러움(잔선 정리), 선 굵기, 잡티 제거, 대비 보정, 선 진하기, 반전, 회전/좌우반전 실시간 조절
  - **지우개 / 펜 보정 브러시**와 실행 취소(Undo), 원본 비교 슬라이더
- **학급 협동화 분할 및 A4 인쇄/다운로드**
  - 학급 인원수 프리셋(4명~36명) 및 자유 행×열 설정 (최대 12×12), 실제 완성 크기(cm) 자동 계산
  - A4 세로/가로 선택, 여백, 자르기 점선, 이어 붙이기 안내, 방향 표시(`▲ 위`), 학생 이름 칸, 교사용 전체 배치도 포함 인쇄/PDF 저장
  - 특정 조각 클릭 시 **단일 조각 재인쇄 / PNG 저장** 및 **전체 조각 ZIP 일괄 다운로드**
- **ChubbyEdu 통합 로그인 & 내 도안 보관함**
  - 비로그인 사용자도 도안 추출과 분할 인쇄·다운로드 가능
  - ChubbyEdu 통합 계정(`chubbyedu-accounts` SSO)으로 로그인하면 도안(원본 + 보정된 테두리선 + 분할 설정)을 Cloudflare D1에 저장·수정·불러오기·삭제 가능

## 기술 스택

- **Cloudflare Workers** + Static Assets (`public/`)
- **Cloudflare D1** (`coop-art`)
- **ChubbyEdu SSO** (`CHUBBY_AUTH` Service Binding → `chubbyedu-accounts` `AuthService` + `ChubbyHooks.deleteUser`)
- 순수 Vanilla HTML/CSS/JS + Canvas 2D 픽셀 처리 엔진 (외부 런타임 의존성 없음)

## 로컬 실행 및 배포

```bash
npm install
npm run db:init:local
npm run dev
```

프로덕션 배포:

```bash
npm run db:init:remote
npm run deploy
```
