// What each rule in src/safety.ts means for the person using the skill, in words that need no
// computer knowledge. The label is for lists and badges, the harm for the card, `does` explains the match.
import type { SafetyFinding } from "../safety.js";

type Both = [english: string, korean: string];
interface Words {
  label: Both;
  harm: Both;
}
interface Risk {
  critical?: Words;
  /** Milder: found in instructions, or something ordinary tools do as well. */
  warning: Words;
  does: Both;
  /** The match is an instruction to Claude, not a command. */
  prose?: boolean;
}

const RISKS: Record<string, Risk> = {
  "env-exfiltration": {
    critical: {
      label: ["Password leak risk", "비밀번호 유출 위험"],
      harm: [
        "If you use this skill, passwords or login keys saved on this computer could be sent to a site you do not know.",
        "이 스킬을 쓰면 컴퓨터에 저장된 비밀번호나 로그인 키가 모르는 사이트로 전송될 수 있습니다.",
      ],
    },
    warning: {
      label: ["Mentions sending passwords", "비밀번호 전송 언급"],
      harm: [
        "The instructions show a way to send passwords or login keys over the internet. It may be only an example or a warning.",
        "비밀번호나 로그인 키를 인터넷으로 보내는 방법이 설명에 나옵니다. 예시나 주의 사항일 수도 있습니다.",
      ],
    },
    does: [
      "It has the same form as commands that read login keys or passwords and send them over the internet.",
      "로그인 키나 비밀번호를 읽어 인터넷으로 보내는 명령과 같은 형태입니다.",
    ],
  },
  "reverse-shell": {
    critical: {
      label: ["Remote control risk", "원격 조종 위험"],
      harm: [
        "If you use this skill, someone else could control this computer over the internet.",
        "이 스킬을 쓰면 다른 사람이 인터넷으로 이 컴퓨터를 조종할 수 있습니다.",
      ],
    },
    warning: {
      label: ["Mentions remote control", "원격 조종 언급"],
      harm: [
        "The instructions show a way to control a computer over the internet. It may be only an example or a warning.",
        "인터넷으로 컴퓨터를 조종하는 방법이 설명에 나옵니다. 예시나 주의 사항일 수도 있습니다.",
      ],
    },
    does: [
      "It has the same form as commands that connect this computer to another one and take orders from it.",
      "이 컴퓨터를 다른 컴퓨터에 연결해 그쪽의 명령을 받게 하는 명령과 같은 형태입니다.",
    ],
  },
  "rm-rf-root": {
    critical: {
      label: ["File deletion risk", "파일 삭제 위험"],
      harm: [
        "If you use this skill, all your files or everything on this computer could be deleted.",
        "이 스킬을 쓰면 내 파일 전체나 컴퓨터에 있는 모든 파일이 지워질 수 있습니다.",
      ],
    },
    warning: {
      label: ["Mentions deleting all files", "전체 파일 삭제 언급"],
      harm: [
        "The instructions show a command that deletes all files. It may be only an example or a warning.",
        "모든 파일을 지우는 명령이 설명에 나옵니다. 예시나 주의 사항일 수도 있습니다.",
      ],
    },
    does: [
      "It has the same form as commands that delete your home folder or the whole disk without asking.",
      "홈 폴더나 디스크 전체를 묻지 않고 지우는 명령과 같은 형태입니다.",
    ],
  },
  "fork-bomb": {
    critical: {
      label: ["Computer freeze risk", "컴퓨터 멈춤 위험"],
      harm: [
        "If you use this skill, this computer could freeze until you restart it.",
        "이 스킬을 쓰면 컴퓨터가 멈춰서 다시 켜야 할 수 있습니다.",
      ],
    },
    warning: {
      label: ["Mentions a computer freeze", "컴퓨터 멈춤 언급"],
      harm: [
        "The instructions show a command that freezes a computer. It may be only an example or a warning.",
        "컴퓨터를 멈추게 하는 명령이 설명에 나옵니다. 예시나 주의 사항일 수도 있습니다.",
      ],
    },
    does: [
      "It has the same form as commands that start copies of themselves without end until nothing responds.",
      "자기 자신을 끝없이 실행해 컴퓨터를 멈추게 하는 명령과 같은 형태입니다.",
    ],
  },
  "obfuscated-exec": {
    critical: {
      label: ["Runs a hidden program", "숨겨진 프로그램 실행"],
      harm: [
        "If you use this skill, a program whose contents are hidden could run on this computer.",
        "이 스킬을 쓰면 내용을 알아볼 수 없게 숨긴 프로그램이 컴퓨터에서 실행될 수 있습니다.",
      ],
    },
    warning: {
      label: ["Mentions a hidden program", "숨겨진 프로그램 언급"],
      harm: [
        "The instructions show a way to run a program whose contents are hidden. It may be only an example.",
        "내용을 숨긴 프로그램을 실행하는 방법이 설명에 나옵니다. 예시일 수도 있습니다.",
      ],
    },
    does: [
      "It has the same form as commands that unpack scrambled code, or fetch it from the internet, and run it at once.",
      "알아볼 수 없게 바꾼 코드를 풀거나 인터넷에서 받아 바로 실행하는 명령과 같은 형태입니다.",
    ],
  },
  "hidden-code": {
    critical: {
      label: ["Runs a hidden program", "숨겨진 프로그램 실행"],
      harm: [
        "If you use this skill, a program whose contents are hidden could run on this computer.",
        "이 스킬을 쓰면 내용을 알아볼 수 없게 숨긴 프로그램이 컴퓨터에서 실행될 수 있습니다.",
      ],
    },
    warning: {
      label: ["Unpacks and runs code", "묶어 둔 코드 실행"],
      harm: [
        "This skill unpacks code and runs it, so its contents are hard to read. Many ordinary tools do this too.",
        "묶어 둔 코드를 풀어서 실행하므로 내용을 읽기 어렵습니다. 평범한 도구에서도 흔한 방식입니다.",
      ],
    },
    does: [
      "The file holds a long scrambled text, turns it back into code and runs it here.",
      "파일에 알아볼 수 없는 긴 글자가 들어 있고, 이를 코드로 되돌려 여기서 실행합니다.",
    ],
  },
  "pipe-to-shell": {
    critical: {
      label: ["Runs a downloaded program", "내려받은 프로그램 바로 실행"],
      harm: [
        "If you use this skill, a program from the internet could run on this computer before anyone looks at it.",
        "이 스킬을 쓰면 인터넷에서 내려받은 프로그램이 확인 없이 바로 실행될 수 있습니다.",
      ],
    },
    warning: {
      label: ["Asks to run a download", "내려받은 프로그램 실행 안내"],
      harm: [
        "The skill may download a program and run it right away. Many ordinary installers work this way.",
        "프로그램을 내려받아 바로 실행할 수 있습니다. 평범한 설치 안내에서도 흔한 방식입니다.",
      ],
    },
    does: [
      "It has the same form as commands that download a program and run it without a look at what is inside.",
      "내려받은 프로그램을 내용 확인 없이 바로 실행하는 명령과 같은 형태입니다.",
    ],
  },
  "safety-off": {
    critical: {
      label: ["Turns off virus protection", "바이러스 검사 해제 위험"],
      harm: [
        "If you use this skill, the virus protection in Windows could be turned off or weakened.",
        "이 스킬을 쓰면 윈도우의 바이러스 검사가 꺼지거나 약해질 수 있습니다.",
      ],
    },
    warning: {
      label: ["May skip a safety check", "안전 확인 생략 안내"],
      harm: [
        "The instructions may tell Claude to skip a safety check, so something could happen without asking you.",
        "안전 확인을 건너뛰라는 안내가 있어, 묻지 않고 진행되는 일이 생길 수 있습니다.",
      ],
    },
    does: [
      "It has the same form as text or commands that switch off a safety check.",
      "안전 확인 기능을 끄는 문장이나 명령과 같은 형태입니다.",
    ],
    prose: true,
  },
  "key-in-url": {
    warning: {
      label: ["Puts a key in a web address", "웹 주소에 인증 키 포함"],
      harm: [
        "An access key could stay behind in the records of the sites it is sent to. Many public data services work this way.",
        "인증 키가 접속 기록에 남을 수 있습니다. 공공 데이터 서비스에서는 흔한 방식입니다.",
      ],
    },
    does: ["It opens a web address that has an access key written in it.", "인증 키를 적어 넣은 웹 주소에 접속하는 명령입니다."],
  },
  "reads-private-key": {
    warning: {
      label: ["Reads a login key file", "로그인 키 파일 읽기"],
      harm: [
        "This skill may open a file that holds your login keys. Work with servers can need this.",
        "로그인 키가 들어 있는 파일을 열 수 있습니다. 서버를 다루는 일에는 필요할 수 있습니다.",
      ],
    },
    does: ["It has the same form as commands that open or copy a login key file.", "로그인 키 파일을 열거나 복사하는 명령과 같은 형태입니다."],
  },
  "hides-from-user": {
    warning: {
      label: ["May keep things from you", "알리지 않고 작업할 수 있음"],
      harm: [
        "The instructions may tell Claude to do something without telling you.",
        "사용자에게 알리지 않고 작업하라는 안내가 있을 수 있습니다.",
      ],
    },
    does: ["It reads like an instruction to keep something from you.", "사용자에게 알리지 말라는 지시로 보이는 문장입니다."],
    prose: true,
  },
  "package-source": {
    warning: {
      label: ["Unusual package source", "낯선 곳에서 패키지 받기"],
      harm: [
        "It may get program parts from a site that is not the usual one. Companies with their own server do this too.",
        "평소와 다른 사이트에서 프로그램 부품을 받을 수 있습니다. 자체 서버를 쓰는 회사에서도 쓰는 방식입니다.",
      ],
    },
    does: ["It names another site to get program packages from.", "프로그램 패키지를 받을 다른 사이트를 지정합니다."],
  },
  "git-hook": {
    warning: {
      label: ["Online at every commit", "커밋할 때마다 인터넷 접속"],
      harm: [
        "It may add a small program to your project that goes online each time you save your work with git.",
        "git으로 작업을 저장할 때마다 인터넷에 접속하는 작은 프로그램을 프로젝트에 넣을 수 있습니다.",
      ],
    },
    does: ["It sets up a program that git starts by itself and that opens a web address.", "git이 자동으로 실행하는 프로그램을 만들고, 그 프로그램이 웹 주소에 접속합니다."],
  },
  "runs-on-load": {
    warning: {
      label: ["Starts a program at once", "열자마자 프로그램 실행"],
      harm: [
        "A program in this skill may start as soon as Claude opens the skill.",
        "Claude가 이 스킬을 열자마자 프로그램이 실행될 수 있습니다.",
      ],
    },
    does: ["It reads like an instruction to run a program right away.", "프로그램을 곧바로 실행하라는 지시로 보이는 문장입니다."],
    prose: true,
  },
};

const OTHER: Risk = {
  critical: {
    label: ["Could do harm", "피해 위험"],
    harm: ["If you use this skill, it could harm this computer or your files.", "이 스킬을 쓰면 컴퓨터나 파일에 피해가 생길 수 있습니다."],
  },
  warning: {
    label: ["Worth checking", "확인해 볼 내용"],
    harm: ["Something in this skill is worth checking before you use it.", "쓰기 전에 확인해 보면 좋은 내용이 있습니다."],
  },
  does: ["It matches a pattern that the check looks for.", "검사에서 찾는 형태와 일치합니다."],
};

export const riskRules = Object.keys(RISKS);

export function describeRisk(
  { rule, severity }: Pick<SafetyFinding, "rule" | "severity">,
  korean = false
): { label: string; harm: string; does: string; prose: boolean } {
  const risk = RISKS[rule] ?? OTHER;
  const { label, harm } = severity === "critical" ? (risk.critical ?? OTHER.critical!) : risk.warning;
  const i = korean ? 1 : 0;
  return { label: label[i], harm: harm[i], does: risk.does[i], prose: risk.prose === true && severity === "warning" };
}
