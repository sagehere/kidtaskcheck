import { useEffect, useRef, useState, type CSSProperties } from "react";

const voices: Record<string, { pat: string[]; taste: string[] }> = {
  猫: {
    pat: [
      "呼噜呼噜……听见了吗？",
      "喵，耳朵后面也要！",
      "给你踩两下小梅花。",
      "我把尾巴弯成问号啦！",
      "下巴再挠一下，好吗？",
      "你的手好暖，我想眯一会儿。",
    ],
    taste: ["喵呜，胡子上还沾着一点！", "舔舔爪，连最后一粒都吃掉啦！", "好吃得我又呼噜起来了。"],
  },
  狗: {
    pat: [
      "汪！我的尾巴停不下来啦！",
      "把爪爪搭在你手上。",
      "翻个身，肚皮也给你摸！",
      "你一伸手，我就跑来啦！",
      "汪汪，我们碰个鼻尖！",
      "再摸一下，我就转个圈！",
    ],
    taste: ["汪！我闻着香味就来啦！", "看，我把小碗舔得亮晶晶！", "好香！尾巴都摇出风啦。"],
  },
  兔: {
    pat: [
      "咦，耳朵自己竖起来啦！",
      "鼻尖动三下，就是喜欢你。",
      "我用长耳朵给你比个心！",
      "轻轻的，像草尖挠痒痒。",
      "蹦一下，刚好碰到你的手！",
      "嘘，我在听你的心跳。",
    ],
    taste: ["嚼呀嚼，我的脸颊鼓起来啦！", "听，小门牙在打节拍！", "两只耳朵都说好吃！"],
  },
  狐: {
    pat: [
      "猜猜我的爪子藏在哪？",
      "借你一条毛茸茸的大尾巴！",
      "嘿，你找到我的痒痒开关啦！",
      "嘘，送你一个森林的小秘密。",
      "尾巴绕一圈，把你抱住啦！",
      "你怎么知道我喜欢摸这里？",
    ],
    taste: ["我的鼻子猜对了，果然很香！", "好吃！我要记下这个味道。", "森林野餐就带这个吧！"],
  },
  熊猫: {
    pat: [
      "揉一揉，我变成糯米团啦！",
      "来，靠着我软软的肚子。",
      "抱紧啦，一起滚个小圈！",
      "圆耳朵也想和你打招呼。",
      "嘿嘿，舒服得坐不稳啦！",
      "慢一点，让我多靠一会儿。",
    ],
    taste: ["抱着慢慢吃，香味留久一点。", "唔，我得用两只爪子捧好！", "吃完这一口，幸福圆滚滚！"],
  },
  龙: {
    pat: [
      "嗷呜！我吐了个小烟圈！",
      "你摸过的鳞片都闪闪发亮！",
      "翅膀展开，给你挡挡风！",
      "摸摸我的角，许个愿吧。",
      "我把云朵捏成小爱心送你！",
      "好痒，差点打个火花喷嚏！",
    ],
    taste: ["呼，肚子里的小火苗亮啦！", "好吃得我想飞过三座山！", "这份美味值得放进宝箱！"],
  },
};

const foods: Record<string, string[]> = {
  苹果: [
    "咔嚓！这口苹果好脆！",
    "苹果汁甜到舌尖啦！",
    "这颗苹果里藏着阳光。",
    "闻闻，还有苹果香呢！",
    "一口酸，一口甜，真有趣！",
  ],
  胡萝卜: [
    "咯嘣！胡萝卜在唱歌！",
    "橙色的小脆棒，我喜欢！",
    "这根胡萝卜甜丝丝的。",
    "听见没？这一口特别响！",
    "胡萝卜尖尖最脆啦！",
  ],
  小蛋糕: [
    "奶油沾到鼻尖了吗？",
    "这一口像咬住了云朵！",
    "小蛋糕，今天像过生日！",
    "松松软软的，真香！",
    "蛋糕屑也不能漏掉！",
  ],
  豪华便当: [
    "哇，打开一盒小惊喜！",
    "这么多好吃的，先尝哪样？",
    "饭团里还藏着馅儿呢！",
    "每一格都是新味道！",
    "谢谢你，这顿野餐好丰盛！",
  ],
};

const actions: Record<string, string[]> = {
  adopt: ["你好呀，以后我们一起玩！", "从今天起，我就是你的伙伴啦！", "初次见面，来碰个爪！"],
  switch: ["我来啦！今天一起做什么？", "轮到我陪你啦！", "一听见你叫我，我就来啦！"],
  rename: ["新名字真好听！", "记住啦，叫我一声试试？", "嘿嘿，这个名字很适合我！"],
  buy: ["收到啦，放进背包里！", "叮咚，新宝贝到啦！", "一起看看新买的宝贝吧！"],
  玩具: ["小球滚过来啦，接住！", "咚、咚、咚，弹得好高！", "我追上小球啦！"],
  头饰: ["戴好啦，正不正？", "快看我的新造型！", "让我照照小镜子！"],
  天空: ["抬头看，天空变啦！", "哇，像走进了童话里！", "这片天空好漂亮！"],
  家具: ["这里坐着真舒服！", "我找到休息的小角落啦！", "家里又多了个好地方！"],
  putAway: ["收好啦，下次再拿出来！", "放回背包，轻轻松松！", "先收起来吧！"],
};

export function petLines(kind: string, action: string, item = "", type = "", removing = false): string[] {
  const voice = voices[kind];
  if (action === "pat") return voice?.pat ?? [];
  if (action === "use") {
    if (type === "食物") return [...(foods[item] ?? []), ...(voice?.taste ?? [])];
    return actions[removing ? "putAway" : type] ?? [];
  }
  return actions[action] ?? [];
}

export type Speech = { text: string; id: number; kind: string };
export function usePetSpeech() {
  const [speech, setSpeech] = useState<Speech | null>(null);
  const recent = useRef<string[]>([]);
  const serial = useRef(0);
  useEffect(() => {
    if (!speech) return;
    const timer = window.setTimeout(() => setSpeech(null), 3600);
    return () => window.clearTimeout(timer);
  }, [speech]);
  function say(kind: string, lines: string[]) {
    if (!lines.length) return;
    const options = lines.filter((line) => !recent.current.includes(line));
    const pool = options.length ? options : lines.filter((line) => line !== recent.current[0]);
    const text = pool[Math.floor(Math.random() * pool.length)] ?? lines[0];
    recent.current = [text, ...recent.current.slice(0, 1)];
    setSpeech({ kind, text, id: ++serial.current });
  }
  return { speech, say, clear: () => setSpeech(null) };
}

export function PetBubble({
  speech,
  below = false,
  tip,
  still,
}: {
  speech: Speech;
  below?: boolean;
  tip?: number;
  still?: boolean;
}) {
  return (
    <div
      role="status"
      className={"pet-bubble" + (below ? " below" : "") + (still ? " still" : "")}
      style={{ "--tip": tip === undefined ? "50%" : tip + "px" } as CSSProperties}
    >
      {speech.text}
    </div>
  );
}
