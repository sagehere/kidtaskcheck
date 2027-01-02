import { PetBubble, petLines, usePetSpeech, type Speech } from "./PetSpeech";
import { FloatingPet } from "./FloatingPet";
import { useState, useEffect, useRef } from "react";
import { api } from "./api/client";
import "./growth.css";

const post = (data: any, path = "/growth") => api(path, { method: "POST", body: JSON.stringify(data) });
const scenes = ["温馨小屋", "森林树屋", "海边小屋", "云端城堡", "冰雪世界", "星空基地", "梦幻王国"];
const artwork = import.meta.glob<string>("./assets/pets/*.png", { eager: true, import: "default" });
const stages = ["幼年期", "成长期", "少年期", "成熟期", "幻想期", "传奇期"];
const levels = [1, 6, 16, 31, 51, 81];
const stageFor = (level = 1) => levels.slice(1).filter((start) => level >= start).length;
// Head positions in the square display area, in percent, from baby to legendary.
const species = {
  猫: {
    file: "cat",
    heads: [
      [62, 21],
      [45, 36],
      [39, 33],
      [71, 16],
      [76, 22],
      [82, 27],
    ],
  },
  狗: {
    file: "dog",
    heads: [
      [50, 9],
      [63, 8],
      [71, 8],
      [70, 8],
      [69, 14],
      [70, 19],
    ],
  },
  兔: {
    file: "rabbit",
    heads: [
      [54, 21],
      [71, 20],
      [76, 19],
      [63, 24],
      [75, 22],
      [76, 28],
    ],
  },
  狐: {
    file: "fox",
    heads: [
      [61, 22],
      [67, 21],
      [78, 18],
      [80, 20],
      [80, 25],
      [77, 28],
    ],
  },
  熊猫: {
    file: "panda",
    heads: [
      [49, 19],
      [43, 26],
      [53, 10],
      [38, 12],
      [50, 17],
      [54, 28],
    ],
  },
  龙: {
    file: "dragon",
    heads: [
      [64, 16],
      [72, 19],
      [71, 19],
      [72, 18],
      [75, 20],
      [79, 22],
    ],
  },
};
const fallback = { 猫: "🐱", 狗: "🐶", 兔: "🐰", 狐: "🦊", 熊猫: "🐼", 龙: "🐲" };
const animals = Object.keys(species) as (keyof typeof species)[];
const sceneOrder = ["早晨", "在校", "回家", "学习", "运动", "其他", "晚间"];
function Buddy({ g, kind = g.active, level }: { g: any; kind?: keyof typeof species; level?: number }) {
  const pet = g.pets.find((x: any) => x.id === kind);
  const stage = stageFor(level ?? pet?.level);
  const { file, heads } = species[kind];
  const [left, top] = heads[stage];
  const src = artwork[`./assets/pets/${file}-${levels[stage]}.png`];
  const label = `${kind}伙伴 · ${stages[stage]}`;
  const [failed, setFailed] = useState("");
  const hat = (kind === g.active ? g.wear : pet?.wear)?.头饰;
  return (
    <span className={g.settings.still ? "buddy still" : "buddy"}>
      {failed === src ? (
        <span className="buddy-fallback" role="img" aria-label={label}>
          {fallback[kind]}
        </span>
      ) : (
        <img key={src} src={src} alt={label} onError={() => setFailed(src)} />
      )}
      {hat && (
        <span className="buddy-hat" style={{ left: left + "%", top: top + "%" }} aria-label={hat} role="img">
          {hat === "龙角星冠" ? "👑" : hat === "花环" ? "🌸" : "🎩"}
        </span>
      )}
    </span>
  );
}
function History({ g }: { g: any }) {
  return (
    <details>
      <summary>成长记录 · {g.coins} 星星币</summary>
      {g.events.map((x: any) => (
        <p key={x.event}>
          {x.day} · {x.pet} · {x.label}　经验 {x.xp} / 币 {x.coins} / 亲密 {x.bond}
        </p>
      ))}
    </details>
  );
}
function FoodList({ g, pet, act }: any) {
  const feedsLeft = Math.max(0, (g.settings.feedLimit ?? 3) - (g.d.feeds || 0));
  return (
    <section className="food-list">
      <strong>给{pet.name}喂食</strong>
      {!feedsLeft ? <p>今天的喂食次数已用完</p> : !g.bondLeft && <p>今日亲密度已达上限</p>}
      {g.shop
        .filter((x: any) => x[2] === "食物")
        .map(([label, , , , bond]: any) => {
          const quantity = g.items[label] || 0;
          const gain = Math.min(g.bondLeft, bond);
          return (
            <div key={label} className="grow-line">
              <span>
                {label} × {quantity} · 亲密 +{gain}
              </span>
              <button
                disabled={!quantity || !feedsLeft || !gain}
                onClick={() => act("use", { item: label, quantity })}
              >
                喂{label}
              </button>
            </div>
          );
        })}
      <small>
        {g.settings.disableDrops
          ? "任务食物奖励已关闭。"
          : "每天第 1、3 项审核通过送苹果，第 5 项送胡萝卜。必做达标送小蛋糕，每周自主打卡三天送豪华便当。"}
        {!g.settings.disableFoodShop && "也可在下方伙伴商店购买食物。"}
      </small>
    </section>
  );
}
export function PocketPartner({ g, childId, reload, openHouse }: any) {
  const voice = usePetSpeech();
  const [open, setOpen] = useState(false);
  const [feeding, setFeeding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const pet = g.pets.find((p: any) => p.id === g.active);
  const limited = g.settings.minutes > 0 && g.d.played >= g.settings.minutes;
  useEffect(() => {
    if (!open) {
      setFeeding(false);
      setNote("");
    }
  }, [open]);
  useEffect(() => {
    if (!open || limited || !g.settings.minutes) return;
    const timer = window.setInterval(() => {
      if (!document.hidden)
        void post({ action: "minute", day: g.day })
          .then(reload)
          .catch(() => {});
    }, 60000);
    return () => window.clearInterval(timer);
  }, [open, limited, g.day, g.settings.minutes]);
  async function act(action: string, data: any) {
    if (busy) return;
    setBusy(true);
    try {
      await post({ action, day: g.day, ...data });
      setOpen(false);
      voice.say(g.active, petLines(g.active, action, data.item, "食物"));
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      try {
        await reload();
      } finally {
        setBusy(false);
      }
    }
  }
  if (!pet || g.settings.off) return null;
  return (
    <FloatingPet
      storageKey={"buddy-position:" + childId}
      name={pet.name}
      avatar={<Buddy g={g} />}
      open={open}
      speech={voice.speech}
      still={g.settings.still}
      onOpen={(next) => {
        if (next) voice.clear();
        setOpen(next);
      }}
    >
      <header>
        <strong>
          {pet.name} · Lv.{pet.level}
        </strong>
        <small>亲密 {pet.bond}</small>
        <button aria-label="关闭互动" onClick={() => setOpen(false)}>
          ×
        </button>
      </header>
      {limited ? (
        <p>今天的互动时间到了，明天见！</p>
      ) : (
        <fieldset disabled={busy}>
          <div className="pet-actions">
            <button onClick={() => act("pat", {})}>摸摸它</button>
            <button
              aria-expanded={feeding}
              onClick={() => {
                setFeeding(!feeding);
                setNote("");
              }}
            >
              喂食
            </button>
            <button onClick={openHouse}>去家园</button>
          </div>
          {feeding && <FoodList g={g} pet={pet} act={act} />}
        </fieldset>
      )}
      <div role="status">{busy ? "正在保存…" : note}</div>
    </FloatingPet>
  );
}
function HouseReply({ g, speech }: { g: any; speech: Speech }) {
  const anchor = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setAway(!entry.isIntersecting), {
      rootMargin: "-74px 0px -80px",
    });
    observer.observe(anchor.current!.parentElement!);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={anchor} className={away ? "house-reply away" : "house-reply"}>
      <PetBubble speech={speech} still={g.settings.still} />
      {away && <Buddy g={g} />}
    </div>
  );
}
function House({ g, act, speech }: { g: any; act: any; speech: Speech | null }) {
  const [feeding, setFeeding] = useState(false);
  const feedsLeft = Math.max(0, (g.settings.feedLimit ?? 3) - (g.d.feeds || 0));
  const [kind, setKind] = useState("猫"),
    [name, setName] = useState(""),
    [preview, setPreview] = useState("");
  const pet = g.pets.find((x: any) => x.id === g.active);
  const [replay, showReplay] = useState(0);
  const item = g.shop.find((x: any) => x[0] === preview && (!x[3] || x[3] === pet?.id));
  return (
    <>
      {pet && (
        <>
          <div className={"habitat scene" + (pet.scene || 0)}>
            <strong>
              {scenes[pet.scene || 0]} · {Object.values(g.wear).filter(Boolean).join(" · ")}
            </strong>
            <div className="garden">
              {speech && speech.kind === g.active && <HouseReply g={g} speech={speech} key={speech.id} />}
              <span>
                {["🪴", "🌳", "🌴", "☁️", "☃️", "🌙", "🏰"][pet.scene || 0]}
                {g.wear.家具 === "小床" ? "🛏️" : g.wear.家具 ? "🪑" : ""}
              </span>
              <Buddy g={g} />
              <span>
                {g.wear.天空 === "花瓣" ? "🌸" : g.wear.天空 ? "🌌" : ""}
                {g.wear.玩具 ? "⚽" : "🌿"}
              </span>
            </div>
            <h2>
              {pet.name} · Lv.{pet.level} · {stages[stageFor(pet.level)]}
              {pet.path && " · " + pet.path}
            </h2>
            {g.settings.ai && (
              <p>
                {pet.name} · {g.greeting || "今天也辛苦了！"}
              </p>
            )}
            <p>
              经验 {pet.xp} {pet.level < 100 && " / " + 4 * pet.level ** 2}　亲密 {pet.bond}　星星币 {g.coins}
            </p>
            <button aria-expanded={feeding} onClick={() => setFeeding(!feeding)}>
              喂食 · 剩 {feedsLeft} 次
            </button>{" "}
            <button type="button" onClick={() => act("pat", {})}>
              摸摸它
            </button>
          </div>
          {feeding && <FoodList g={g} pet={pet} act={act} />}
          <div className="actions">
            {g.pets.map((x: any) => (
              <button key={x.id} disabled={x.id === pet.id} onClick={() => act("switch", { kind: x.id })}>
                {x.name} · {x.id}
              </button>
            ))}
            {!g.settings.locked && (
              <button
                onClick={() => {
                  const n = prompt("新昵称", pet.name);
                  if (n) act("rename", { name: n });
                }}
              >
                改昵称
              </button>
            )}
          </div>
          <details>
            <summary>成长相册与场景</summary>
            {pet.album.map((m: any) => (
              <button key={m.level} onClick={() => showReplay(m.level)}>
                {m.date} · Lv.{m.level} 进化纪念
              </button>
            ))}
            {replay > 0 && (
              <div className="habitat">
                <Buddy g={g} level={replay} />
                <p>
                  {pet.name} · Lv.{replay} · {stages[stageFor(replay)]}
                </p>
                <button onClick={() => showReplay(0)}>收起纪念</button>
              </div>
            )}
            <p>
              有效日连续检查 {g.streak} 天 · {g.closeCount || 0} 次收尾
            </p>
            <div className="badge-shelf">
              {g.badges.map((b: any) => (
                <span key={b.name}>
                  {b.progress === b.goal ? "🏅" : "☆"} {b.name} · {b.progress}/{b.goal}
                </span>
              ))}
            </div>
          </details>
          <details>
            <summary>伙伴商店与背包</summary>
            {g.shop.map(([label, cost, type, species]: any) => (
              <div className="grow-line" key={label}>
                <span>
                  {label} · {cost === null ? "奖励限定" : cost + " 币"}　已拥有 {g.items[label] || 0}
                </span>
                {species && pet.id !== species && <small>仅适合{species}伙伴</small>}
                {(!species || pet.id === species) &&
                  cost !== null &&
                  (type === "食物" ? !g.settings.disableFoodShop : !g.items[label]) && (
                    <button onClick={() => setPreview(label)}>查看</button>
                  )}
                {(!species || pet.id === species) && type !== "食物" && !!g.items[label] && (
                  <button onClick={() => act("use", { item: label, quantity: g.items[label] }, "搭配已更新")}>
                    {g.wear[type] === label ? "收起" : "使用"}
                  </button>
                )}
              </div>
            ))}
            {item && (
              <div className="grow-line">
                {item[2] === "头饰" && <Buddy g={{ ...g, wear: { ...g.wear, 头饰: preview } }} />}
                {preview} · {item[2]} · 购买后 {g.coins - item[1]} 币{" "}
                <button
                  disabled={g.coins < item[1]}
                  onClick={() => {
                    act("buy", { item: preview, quantity: g.items[preview] || 0 });
                    setPreview("");
                  }}
                >
                  确认购买
                </button>
                <button onClick={() => setPreview("")}>取消</button>
              </div>
            )}
          </details>
          <History g={g} />
        </>
      )}
      {!g.settings.locked && g.pets.length < 6 && (
        <details open={!pet}>
          <summary>{pet ? "伙伴图鉴 · 累计 400 经验开放更多伙伴" : "免费领养 · 选择你的伙伴"}</summary>
          <div className="grow-animals">
            {animals.map((x, i) => (
              <button
                key={x}
                aria-pressed={kind === x}
                disabled={g.pets.some((p: any) => p.id === x)}
                onClick={() => setKind(x)}
              >
                <Buddy g={g} kind={x} />
                {["温柔小猫", "热情小狗", "细心兔子", "机灵狐狸", "乐观熊猫", "勇敢小龙"][i]}
              </button>
            ))}
          </div>
          <label>
            给{kind}起个名字
            <input value={name} maxLength={12} onChange={(e) => setName(e.target.value)} />
          </label>
          <button
            className="primary"
            disabled={!name.trim() || g.pets.some((x: any) => x.id === kind)}
            onClick={() => act("adopt", { name, kind }, "欢迎新伙伴！")}
          >
            确认领养
          </button>
        </details>
      )}
      {!pet && g.settings.locked && "家长已暂停领养"}
    </>
  );
}
function Diary({ g, dash, act, send, house }: any) {
  const [tomorrow, nextDay] = useState(false);
  const [reason, setReason] = useState("忘记做了");
  const issues = [
    ...new Set([
      ...(dash.dailyReview?.items || [])
        .filter(
          (x: any) =>
            !x.revoked_at &&
            !x.reversed &&
            x.amount < 0 &&
            ["criticism", "task_required_penalty"].includes(x.source_type),
        )
        .map((x: any) => (x.sourceLabel || x.note || "").replace(/^任务[：:]/, "")),
      ...dash.tasks.filter((x: any) => x.submissionStatus === "rejected").map((x: any) => x.title),
    ]),
  ].slice(0, 3);
  return (
    <>
      {!house && (
        <>
          {" "}
          <details>
            <summary>今日目标 · {g.d.goals?.join("、") || "选一件想做好的事"}</summary>
            <label>
              <input type="checkbox" checked={tomorrow} onChange={(e) => nextDay(e.target.checked)} />{" "}
              设置明天的目标
            </label>
            <form
              key={String(tomorrow)}
              onSubmit={(e) => {
                e.preventDefault();
                act("goals", { tomorrow, goals: new FormData(e.currentTarget).getAll("goal") });
              }}
            >
              {[0, 1, 2].map((i) => (
                <input
                  key={i}
                  name="goal"
                  aria-label={"目标" + (i + 1)}
                  placeholder={i ? "可选" : "今晚自己检查书包"}
                  defaultValue={(tomorrow ? g.d.tomorrow : g.d.goals)?.[i]}
                />
              ))}
              <button>保存目标</button>
            </form>
          </details>
        </>
      )}{" "}
      {(house || g.settings.off) && (
        <>
          <p>本周挑战 · 自主打卡三天</p>{" "}
          <details>
            <summary>
              伙伴成长日记 · {g.plans.filter((x: any) => !["已核对", "已改进"].includes(x.state)).length}{" "}
              项跟进
            </summary>
            {g.plans.map((x: any) => (
              <div key={x.id}>
                <strong>
                  {x.topic} · {x.state}
                </strong>
                <p>
                  {x.reason} → {x.todo}
                </p>
                {["进行中", "再试试"].includes(x.state) && (
                  <>
                    <button
                      disabled={
                        !!x.taskId && (g.day <= x.date || !g.slots.some((slot: any) => slot.id === x.taskId))
                      }
                      onClick={() => act("attempt", { id: x.id, done: true })}
                    >
                      做到了，交给家长确认
                    </button>
                    <button
                      onClick={() => {
                        const todo = prompt("换一个办法", x.todo);
                        if (todo) act("attempt", { id: x.id, todo });
                      }}
                    >
                      换个办法
                    </button>
                  </>
                )}
              </div>
            ))}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const data = Object.fromEntries(new FormData(e.currentTarget));
                const loss = dash.dailyReview?.items.find(
                  (x: any) =>
                    !x.revoked_at &&
                    !x.reversed &&
                    x.amount < 0 &&
                    ["criticism", "task_required_penalty"].includes(x.source_type) &&
                    (x.sourceLabel || x.note || "").replace(/^任务[：:]/, "") === data.topic,
                );
                const task = dash.tasks.find((t: any) => t.title === data.topic);
                const source = loss?.id || g.slots.find((s: any) => s.id === task?.id && s.issue)?.issue;
                act("plan", { ...data, source });
              }}
            >
              <p>建议复盘 · {issues.join("、") || "暂无"}</p>
              <label>
                想改进哪件事？
                <input name="topic" required list="growth-issues" defaultValue={issues[0] || ""} />
              </label>
              <datalist id="growth-issues">
                {issues.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </datalist>
              <select name="reason" value={reason} onChange={(e) => setReason(e.target.value)}>
                {["忘记做了", "做完忘交", "时间不够", "遇到困难", "请家长核对"].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              {reason === "做完忘交" && <small>可以在今日 → 更多中申请补报</small>}
              <input name="todo" required placeholder="下次准备怎么做？" />
              <button>记下计划</button>
            </form>
          </details>
        </>
      )}{" "}
      {!house && (
        <details>
          <summary>
            做过但忘交了 · 补报记录{" "}
            {g.makeups.some((x: any) => x.question && !x.answer && x.status === "pending") && "（请补充）"}
          </summary>
          {g.makeups.map((x: any, i: number) => (
            <p key={i}>
              {x.day} {x.title} ·{" "}
              {x.status === "pending" ? "待核实" : x.status === "approved" ? "已通过" : "未通过"}{" "}
              {x.review_note} {x.question} {x.answer}{" "}
              {x.question && !x.answer && x.status === "pending" && (
                <button
                  type="button"
                  onClick={() => {
                    const answer = prompt(x.question);
                    if (answer) act("answer", { id: x.submission, answer });
                  }}
                >
                  补充说明
                </button>
              )}
            </p>
          ))}
          {g.settings.pauseMakeup ? (
            <p>暂不接收新补报，仍可回复原申请。</p>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                const [makeupDay, taskId] = String(data.get("which")).split("/");
                send({ taskId, makeupDay, detail: data.get("detail") });
              }}
            >
              <select name="which" required>
                <option value="">选择原任务</option>
                {[
                  ...dash.tasks
                    .filter((t: any) => t.period === "daily" && t.submitLockReason === "deadline")
                    .map((t: any) => ({ ...t, date: g.day })),
                  ...g.yesterdayTasks,
                ].map((x: any) => (
                  <option key={(x.date || g.yesterday) + x.id} value={(x.date || g.yesterday) + "/" + x.id}>
                    {x.date || g.yesterday} · {x.title}
                  </option>
                ))}
              </select>
              <input name="detail" required placeholder="什么时候完成的？为什么漏交？" maxLength={80} />
              <button>申请家长核实</button>
            </form>
          )}
        </details>
      )}
    </>
  );
}
export function Growth({ dash, house, reload, view = "home", setView }: any) {
  const g = dash.growth,
    d = g.d;
  const [key, setKey] = useState(""),
    [prev, setPrev] = useState(""),
    [filter, setFilter] = useState("全部");
  const [note, setNote] = useState(""),
    [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState("");
  const lock = useRef(false);
  const [permission, setPermission] = useState(
    typeof Notification === "undefined" ? "unsupported" : Notification.permission,
  );
  useEffect(() => {
    if (typeof Notification === "undefined") return;
    const sync = () => setPermission(Notification.permission);
    window.addEventListener("focus", sync);
    return () => window.removeEventListener("focus", sync);
  }, []);
  const pet = !g.settings.off && g.pets.find((x: any) => x.id === g.active);

  const late =
    g.clock >= g.end ||
    view === "close" ||
    d.close ||
    (g.slots.length > 0 && g.slots.every((x: any) => x.late));
  const order = (t: any) => sceneOrder.indexOf(g.settings.groups[t.id] || "其他");
  const slots = g.slots
    .map((x: any) => {
      const t = dash.tasks.find((t: any) => t.id === x.id);
      if (!t) return null;
      const sent = t.usedCount > x.i;
      const rejected = x.rejected;
      const m = d.marks[x.key];
      const status = sent
        ? x.sent === "approved"
          ? "已通过"
          : "已提交"
        : m || (rejected ? "需修改" : x.late && !late ? "未到时" : "待检查");
      return {
        ...x,
        t,
        status,
        sent,
        seen: sent || !!m || rejected,
        done: sent || ["未完成", "家长跟进"].includes(m),
      };
    })
    .filter(Boolean)
    .sort(
      (a: any, b: any) =>
        Number(a.late) - Number(b.late) ||
        order(a.t) - order(b.t) ||
        a.t.category_name.localeCompare(b.t.category_name) ||
        (a.t.wallSortOrder ?? 9999) - (b.t.wallSortOrder ?? 9999),
    );
  const pending = slots.filter((x: any) => !x.done);
  const first = slots.filter((x: any) => !x.late);
  const queue = late ? pending : first.filter((x: any) => !x.seen || x.status === "需修改");
  const focus = slots.find((x: any) => x.key === key) || queue[0];
  const t = focus?.t;
  const pendingIndex = slots.find((x: any) => x.id === t?.id && x.i === t?.usedCount);
  const submitIndex = focus?.i === t?.usedCount;
  const line = (arr: any[]) =>
    "已检查 " +
    arr.filter((x) => x.seen).length +
    "/" +
    arr.length +
    " · 已提交 " +
    arr.filter((x) => x.sent).length +
    "/" +
    arr.length;
  const voice = usePetSpeech();
  const run = async (fn: () => Promise<unknown>, msg: string, advance = false, onSuccess?: () => void) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNote("");
    try {
      await fn();
      await reload();
      setNote(msg);
      onSuccess?.();
      if (advance) {
        setPrev(focus.key);
        setKey("");
        setDetail("");
        if (view === "single") setView("list");
      }
    } catch (e) {
      setNote((e as Error).message);
      await reload();
    } finally {
      setBusy(false);
      lock.current = false;
    }
  };
  const act = (action: string, data: any = {}, msg = "已保存") => {
    const type = g.shop?.find(([name]: string[]) => name === data.item)?.[2];
    const kind = data.kind || g.active;
    const lines = house ? petLines(kind, action, data.item, type, !!type && g.wear[type] === data.item) : [];
    if (house) voice.clear();
    return run(
      () => post({ action, day: g.day, ...data }),
      lines.length ? "" : msg,
      false,
      () => voice.say(kind, lines),
    );
  };
  const send = (data: any) => {
    const id =
      "growth:" +
      dash.child.id +
      ":" +
      g.day +
      ":" +
      data.taskId +
      ":" +
      (data.makeupDay || data.expectedUsed);
    const token =
      sessionStorage.getItem(id) ||
      Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    sessionStorage.setItem(id, token);
    return run(
      async () => {
        await post({ ...data, day: g.day, token }, "/task-submissions");
        sessionStorage.removeItem(id);
      },
      "记好了，等待家长审核",
      !data.makeupDay,
    );
  };
  const mark = (value: string) =>
    run(
      async () => {
        if (value === "求助" && t.helpStatus !== "pending")
          await post({ taskId: t.id, reason: "需要一起做" }, "/task-submissions/help");
        await post({ action: "mark", key: focus.key, mark: value, day: g.day });
      },
      "已记录",
      true,
    );
  useEffect(() => {
    if (pet && !g.events.some((x: any) => x.event === "visit" + g.day) && slots.length)
      void post({ action: "visit", day: g.day })
        .then(reload)
        .catch(() => {});
  }, [g.day, g.active]);
  useEffect(() => {
    if (
      !g.settings.remind ||
      house ||
      !queue.length ||
      g.settings.pauseGuide ||
      (!late && d.first) ||
      g.clock < g.after ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;
    const k = "remind:" + dash.child.id + g.day + (g.clock >= g.end ? "end" : "start");
    try {
      if (!localStorage.getItem(k)) {
        new Notification(g.clock >= g.end ? "一起做睡前检查" : "欢迎回家，开始打卡吧").onclick = () => {
          window.focus();
          setView("round");
        };
        localStorage.setItem(k, "1");
      }
    } catch {}
  }, [g.day, g.clock, g.settings.remind, permission, queue.length]);
  const radio = (field: string, title: string) => (
    <div className="actions">
      <small>{title}</small>
      {["自己想起", "家人提醒", "记不清"].map((value) => (
        <button key={value} aria-pressed={d[field] === value} onClick={() => act(field, { value })}>
          {value}
        </button>
      ))}
    </div>
  );
  const checks = slots.filter((x: any) => x.seen).length;
  useEffect(() => {
    if (!house || !g.settings.minutes || !pet || d.played >= g.settings.minutes) return;
    const timer = window.setInterval(() => {
      if (!document.hidden)
        void post({ action: "minute", day: g.day })
          .then(reload)
          .catch(() => {});
    }, 60000);
    return () => window.clearInterval(timer);
  }, [g.day, house, g.settings.minutes, g.active, d.played]);
  const groups = Array.from(new Set<string>(slots.map((x: any) => x.t.category_name)));
  return (
    <section className={house || view !== "home" ? "panel growth" : "panel growth quick-check"}>
      <fieldset disabled={busy}>
        {house && g.settings.minutes > 0 && d.played >= g.settings.minutes ? (
          <p>今天的互动时间到了，明天见！仍可去今日打卡。</p>
        ) : house ? (
          <House speech={voice.speech} key={g.active} g={{ ...g, greeting: dash.aiGreeting }} act={act} />
        ) : (
          <>
            {view !== "home" ? (
              <div className="grow-line">
                <strong>{line(slots)}</strong>
                <small>未完成 {slots.filter((x: any) => x.status === "未完成").length} 项</small>
              </div>
            ) : (
              <>
                <div className="quick-row">
                  {!g.settings.pauseGuide && (
                    <>
                      <div>
                        {slots.length
                          ? "已提交 " + slots.filter((x: any) => x.sent).length + "/" + slots.length
                          : "今天没有安排"}
                        {!!slots.length && (
                          <progress value={slots.filter((x: any) => x.sent).length} max={slots.length} />
                        )}
                      </div>
                      {!!slots.length && (
                        <button
                          className="primary"
                          onClick={() => {
                            setKey("");
                            setView("round");
                          }}
                        >
                          {late ? "睡前检查" : d.first ? "查看本轮" : checks ? "继续打卡" : "开始打卡"} ·{" "}
                          {queue.length} 项
                        </button>
                      )}
                    </>
                  )}
                  {g.d.goals?.length > 0 && <small>{g.d.goals.join("、")}</small>}
                </div>
                <details>
                  <summary>
                    更多
                    {g.makeups.some((x: any) => x.question && !x.answer && x.status === "pending") &&
                      " · 补报待补充"}
                  </summary>
                  {!g.settings.pauseGuide && (
                    <div className="actions">
                      {!late && !!slots.length && (
                        <button
                          onClick={() => {
                            setKey("");
                            setView("close");
                          }}
                        >
                          提前收尾
                        </button>
                      )}
                    </div>
                  )}
                  {g.settings.remind && permission !== "default" && (
                    <p>
                      {permission === "granted"
                        ? "已开启本机提醒（网页打开时）"
                        : "仅站内可见 · 浏览器未授权或不支持"}
                    </p>
                  )}
                  {g.settings.remind && permission === "default" && (
                    <button
                      onClick={async () => {
                        try {
                          setNote(
                            (await Notification.requestPermission()) === "granted"
                              ? "网页打开时提醒"
                              : "仅站内提示",
                          );
                          setPermission(Notification.permission);
                        } catch {
                          setPermission("unsupported");
                          setNote("仅站内提示");
                        }
                      }}
                    >
                      开启本机提醒（网页打开时）
                    </button>
                  )}
                  <Diary g={g} dash={dash} act={act} send={send} />
                </details>
              </>
            )}

            {view === "list" && (
              <>
                <select aria-label="筛选清单" value={filter} onChange={(e) => setFilter(e.target.value)}>
                  {["全部", "待处理", "待检查", "稍后做", "求助", "需修改", "已提交", "已通过", "未完成"].map(
                    (x) => (
                      <option key={x}>{x}</option>
                    ),
                  )}
                </select>
                {filter !== "全部" && (
                  <button onClick={() => setFilter("全部")}>查看全部 · 仍需处理 {pending.length} 项</button>
                )}
                {groups.map((group) => {
                  const list = slots.filter(
                    (x: any) =>
                      x.t.category_name === group &&
                      (filter === "全部" || (filter === "待处理" ? !x.done : x.status === filter)),
                  );
                  return list.length ? (
                    <details
                      key={
                        group +
                        filter +
                        list
                          .filter((x: any) => x.status === "需修改")
                          .map((x: any) => x.key)
                          .join()
                      }
                      open={filter !== "全部" || list.some((x: any) => !x.done)}
                    >
                      <summary>
                        {group} · {line(list)}
                      </summary>
                      {list.map((x: any) => (
                        <button
                          className="grow-line"
                          key={x.key}
                          onClick={() => {
                            setDetail("");
                            setKey(x.key);
                            setView("single");
                          }}
                        >
                          {x.t.title} {x.i ? x.i + 1 : ""}
                          <span>{x.status}</span>
                        </button>
                      ))}
                    </details>
                  ) : null;
                })}
              </>
            )}
            {["round", "close", "single"].includes(view) && focus && focus.sent && (
              <button
                onClick={() => {
                  setKey("");
                  setView("round");
                }}
              >
                已送审，继续检查
              </button>
            )}
            {["round", "close", "single"].includes(view) &&
              (focus ? (
                <div className="focus-task">
                  <small>
                    {g.settings.groups[t.id] || t.category_name}　·　{focus.status}　·　
                    {line(late || view === "single" ? slots : first)}
                    {" · 第 " +
                      ((late || view === "single" ? slots : first).findIndex(
                        (x: any) => x.key === focus.key,
                      ) +
                        1) +
                      "/" +
                      (late || view === "single" ? slots : first).length +
                      " 项"}
                  </small>
                  <h2>
                    {t.title}
                    {t.required_count > 1 ? " · 第 " + (focus.i + 1) + " 次" : ""}
                  </h2>
                  <p>
                    {t.description} {focus.status === "需修改" && t.rejectionNote}
                  </p>
                  {t.helpStatus === "received" && <p>家长已收到求助</p>}
                  {g.plans
                    .filter(
                      (x: any) =>
                        (x.taskId === t.id || x.topic === t.title) &&
                        x.date < g.day &&
                        ["进行中", "再试试"].includes(x.state),
                    )
                    .map((x: any) => (
                      <div key={x.id}>
                        上次的办法 · {x.todo}
                        <button onClick={() => act("attempt", { id: x.id, done: true })}>
                          做到了，交家长确认
                        </button>
                      </div>
                    ))}
                  {focus.status === "已提交" && (
                    <button
                      onClick={() => {
                        const note = prompt("请告诉家长需要纠正什么");
                        if (note)
                          act(
                            "correct",
                            { id: focus.submission, task: t.id, period: t.periodKey, note },
                            "已在原提交标注纠正说明",
                          );
                      }}
                    >
                      申请纠正
                    </button>
                  )}
                  {!focus.sent && (
                    <>
                      <input
                        placeholder="完成时段（可选）"
                        value={detail}
                        onChange={(e) => setDetail(e.target.value)}
                      />
                      {t.canSubmit ? (
                        <button
                          className="primary"
                          onClick={() =>
                            submitIndex
                              ? send({
                                  taskId: t.id,
                                  expectedUsed: t.usedCount,
                                  detail: detail || g.settings.groups[t.id] || t.category_name,
                                })
                              : setKey(pendingIndex?.key || "")
                          }
                        >
                          {!submitIndex ? "先处理第 " + (t.usedCount + 1) + " 次" : "已完成，提交"}
                        </button>
                      ) : (
                        <p>已截止，可返回申请补报或联系家长</p>
                      )}
                      <div className="actions">
                        {!late && <button onClick={() => mark("稍后做")}>稍后做</button>}
                        <button onClick={() => mark(late ? "未完成" : "没做")}>今天没做</button>
                        {late && ["求助", "家长跟进"].includes(focus.status) ? (
                          <button onClick={() => mark("家长跟进")}>已告知家长，先结束</button>
                        ) : (
                          <button onClick={() => mark("求助")}>需要帮助</button>
                        )}
                      </div>
                    </>
                  )}
                  <div className="actions">
                    {prev && prev !== focus.key && (
                      <button
                        onClick={() => {
                          setKey(prev);
                          setDetail("");
                        }}
                      >
                        上一项
                      </button>
                    )}
                    {key && view !== "single" && (
                      <button
                        onClick={() => {
                          setKey("");
                          setDetail("");
                        }}
                      >
                        回到进度
                      </button>
                    )}
                    {"speechSynthesis" in window && (
                      <button onClick={() => speechSynthesis.speak(new SpeechSynthesisUtterance(t.title))}>
                        朗读
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <h3>{!late && !first.length ? "第一轮没有安排" : line(late ? slots : first)}</h3>
                  <p>
                    稍后做 {slots.filter((x: any) => x.status === "稍后做").length} 项 · 求助{" "}
                    {slots.filter((x: any) => x.status === "求助").length} 项 · 未到时{" "}
                    {slots.filter((x: any) => x.status === "未到时").length} 项
                  </p>
                  {radio("start", "今天怎么开始的？")}
                  {late && radio("finish", "怎么想起收尾的？")}
                  {(late || first.length > 0) && (
                    <button
                      className="primary"
                      onClick={() => act(late ? "close" : "first", {}, "检查已保存")}
                    >
                      {late
                        ? d.close
                          ? "已收尾 · 再次确认"
                          : "确认收尾"
                        : d.first
                          ? "已完成第一轮"
                          : "结束第一轮"}
                    </button>
                  )}
                </>
              ))}
            {view !== "home" && (
              <button
                onClick={() => {
                  setView("home");
                  setKey("");
                  setDetail("");
                }}
              >
                返回今日
              </button>
            )}
          </>
        )}
        {house && <Diary house g={g} dash={dash} act={act} send={send} />}
      </fieldset>
      <div role="status">{busy ? "正在保存…" : note}</div>
    </section>
  );
}
export function FamilyGrowth({ child, mode }: { child: any; mode: "settings" | "report" | "pending" }) {
  const [g, set] = useState<any>(),
    [err, error] = useState(""),
    [busy, wait] = useState(false),
    [range, setRange] = useState(7);
  const path = "/growth?child=" + encodeURIComponent(child.id);
  async function refresh(data?: any) {
    wait(true);
    error("");
    try {
      if (data) await post(data, path);
      set(await api(path));
      if (data) error("已保存");
    } catch (e) {
      error((e as Error).message);
    } finally {
      wait(false);
    }
  }
  const v = g?.settings;
  const update = (changes: any) => set({ ...g, settings: { ...v, ...changes } });
  const dates = Object.keys(g?.days || {})
    .filter((date) => !g.inactive.includes(date))
    .sort()
    .reverse();
  const logs = dates
    .filter((x) => Date.parse(g.day) - Date.parse(x) < range * 86400000)
    .map((x) => g.days[x]);
  const verified = logs.filter((x) => x.close && x.count !== undefined);
  const earlier = dates
    .filter(
      (x) =>
        Date.parse(g.day) - Date.parse(x) >= range * 86400000 &&
        Date.parse(g.day) - Date.parse(x) < 2 * range * 86400000,
    )
    .map((x) => g.days[x])
    .filter((x) => x.count !== undefined);
  const metrics = (list: any[]) =>
    list.length
      ? list.filter((x) => x.auto).length +
        "/" +
        list.length +
        " 天自主收尾，日均提醒 " +
        (list.reduce((n, x) => n + x.count, 0) / list.length).toFixed(1) +
        " 次"
      : "暂无核实样本";
  const pending = mode === "pending";

  const due = dates.filter((date) => g.days[date].close && g.days[date].count === undefined);
  const count = !g
    ? child.growthPending
    : due.length + (g?.plans.filter((x: any) => x.state === "待核实").length || 0);
  if (pending && !count && (!err || err === "已保存")) return null;
  return (
    <details
      className="panel growth"
      onToggle={(e) => {
        if (e.currentTarget.open && !g) void refresh();
      }}
    >
      <summary>
        {child.display_name} ·{" "}
        {pending ? "待核实事项 " + count : mode === "settings" ? "打卡与伙伴设置" : "成长分析与伙伴记录"}
      </summary>
      {busy && "加载中…"}
      <div role="status">{err}</div>
      {g && (
        <fieldset disabled={busy}>
          {mode === "settings" ? (
            <>
              <details name={"settings-" + child.id}>
                <summary>打卡设置</summary>{" "}
                {Object.entries({
                  after: "上学日放学",
                  end: "上学日收尾",
                  weekend: "休息日开始",
                  rest: "休息日收尾",
                }).map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <input type="time" value={v[key]} onChange={(e) => update({ [key]: e.target.value })} />
                  </label>
                ))}
                {Object.entries({
                  pauseGuide: "暂停集中检查，使用原任务墙",
                  pauseMakeup: "暂停新补报",
                  remind: "允许网页提醒",
                }).map(([key, label]) => (
                  <label key={key}>
                    <input
                      type="checkbox"
                      checked={!!v[key]}
                      onChange={(e) => update({ [key]: e.target.checked })}
                    />
                    {label}
                  </label>
                ))}
                <label>
                  临时调整日期
                  <input
                    type="date"
                    value={v.override || ""}
                    onChange={(e) =>
                      update({ override: e.target.value, startToday: v.after, endToday: v.end })
                    }
                  />
                </label>
                {v.override && (
                  <>
                    <label>
                      临时开始
                      <input
                        type="time"
                        value={v.startToday}
                        onChange={(e) => update({ startToday: e.target.value })}
                      />
                    </label>
                    <label>
                      临时收尾
                      <input
                        type="time"
                        value={v.endToday}
                        onChange={(e) => update({ endToday: e.target.value })}
                      />
                    </label>
                  </>
                )}
              </details>
              <details name={"settings-" + child.id}>
                <summary>任务分组</summary>{" "}
                <p>
                  晚间组只在收尾时引导，其余在第一轮。仅任务墙的可选项不纳入检查。请在规则里核对原有硬截止。
                </p>
                {Array.from(new Set<string>(g.tasks.map((x: any) => x.category_id))).map((id) => (
                  <label key={id}>
                    批量分组 ·{" "}
                    {g.tasks
                      .filter((x: any) => x.category_id === id)
                      .map((x: any) => x.title)
                      .join("、")}
                    <select
                      value=""
                      onChange={(e) =>
                        update({
                          groups: {
                            ...v.groups,
                            ...Object.fromEntries(
                              g.tasks
                                .filter((x: any) => x.category_id === id)
                                .map((t: any) => [t.id, e.target.value]),
                            ),
                          },
                        })
                      }
                    >
                      <option value="" disabled>
                        选择场景
                      </option>
                      {sceneOrder.map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                  </label>
                ))}
                {g.tasks.map((t: any) => (
                  <label key={t.id}>
                    {t.title}
                    {t.submission_deadline_json && " · 检查截止"}
                    <select
                      value={v.groups[t.id] || "其他"}
                      onChange={(e) => update({ groups: { ...v.groups, [t.id]: e.target.value } })}
                    >
                      {!t.is_required && <option value="仅清单">仅任务墙</option>}
                      {sceneOrder.map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                  </label>
                ))}
                {g.tasks
                  .filter((t: any) => t.period !== "daily")
                  .map((t: any) => {
                    const selected = v.schedule?.[t.id] || [];
                    return (
                      <details key={t.id}>
                        <summary>{t.title} · 集中检查日（不选则按原规则）</summary>
                        {["日", "一", "二", "三", "四", "五", "六"].map((label, i) => (
                          <button
                            key={i}
                            aria-pressed={selected.includes(i)}
                            onClick={() =>
                              update({
                                schedule: {
                                  ...v.schedule,
                                  [t.id]: selected.includes(i)
                                    ? selected.filter((n: number) => n !== i)
                                    : [...selected, i],
                                },
                              })
                            }
                          >
                            周{label}
                          </button>
                        ))}
                      </details>
                    );
                  })}
              </details>
              <details name={"settings-" + child.id}>
                <summary>伙伴设置</summary>{" "}
                {Object.entries({
                  off: "停用伙伴",
                  locked: "暂停领养与改名",
                  still: "减少动画",
                  ai: "伙伴显示已有 AI 寄语",
                  disableDrops: "关闭任务食物奖励",
                  disableFoodShop: "禁止购买食物",
                }).map(([key, label]) => (
                  <label key={key}>
                    <input
                      type="checkbox"
                      checked={!!v[key]}
                      onChange={(e) => update({ [key]: e.target.checked })}
                    />
                    {label}
                  </label>
                ))}
                {["经验", "星星币", "亲密"].map((x, i) => (
                  <label key={x}>
                    {x}日上限
                    <input
                      type="number"
                      value={v.caps[i]}
                      onChange={(e) =>
                        update({
                          caps: v.caps.map((n: number, j: number) => (i === j ? Number(e.target.value) : n)),
                        })
                      }
                    />
                  </label>
                ))}
                <label>
                  每日家园互动
                  <select
                    value={v.minutes || 0}
                    onChange={(e) => update({ minutes: Number(e.target.value) })}
                  >
                    {[0, 5, 10, 15, 30].map((n) => (
                      <option key={n} value={n}>
                        {n ? n + " 分钟" : "不限时"}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  每日喂食次数
                  <select
                    value={v.feedLimit ?? 3}
                    onChange={(e) => update({ feedLimit: Number(e.target.value) })}
                  >
                    {[0, 1, 2, 3, 4, 5].map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
              </details>{" "}
              <button className="primary" onClick={() => refresh({ action: "settings", settings: v })}>
                保存安排
              </button>
            </>
          ) : (
            <>
              {!pending && (
                <>
                  <GrowthReport g={g} range={range} />
                  <p>
                    已核实漏交{" "}
                    {
                      g.makeups.filter(
                        (x: any) =>
                          x.status === "approved" && Date.parse(g.day) - Date.parse(x.day) < range * 86400000,
                      ).length
                    }{" "}
                    次 · 复盘{" "}
                    {
                      g.plans.filter((x: any) => Date.parse(g.day) - Date.parse(x.date) < range * 86400000)
                        .length
                    }{" "}
                    项 · 已改进{" "}
                    {
                      g.plans.filter(
                        (x: any) =>
                          x.state === "已改进" && Date.parse(g.day) - Date.parse(x.date) < range * 86400000,
                      ).length
                    }{" "}
                    项
                  </p>
                </>
              )}
              {g.plans
                .filter((x: any) => !pending || x.state === "待核实")
                .map((x: any) => (
                  <div key={x.id}>
                    <p>
                      {x.topic} · {x.reason} → {x.todo} · {x.state}
                    </p>
                    {x.state === "待核实" && (
                      <>
                        <button onClick={() => refresh({ action: "verify", id: x.id, ok: true })}>
                          {x.disputed ? "核对完毕" : "确认改进"}
                        </button>
                        <button onClick={() => refresh({ action: "verify", id: x.id })}>再试试</button>
                      </>
                    )}
                  </div>
                ))}
              {!pending && (
                <>
                  {" "}
                  <select value={range} onChange={(e) => setRange(+e.target.value)}>
                    <option value={7}>最近七天</option>
                    <option value={30}>最近三十天</option>
                  </select>
                  <p>
                    本期 · {metrics(verified)}
                    <br />
                    上期 · {metrics(earlier)}
                  </p>
                  <p>
                    收尾 {logs.filter((x) => x.close).length} 天 · 已核实 {verified.length} 天 · 自主{" "}
                    {verified.length ? verified.filter((x) => x.auto).length : "待核实"} · 家人提醒{" "}
                    {verified.length ? verified.reduce((n, x) => n + x.count, 0) + " 次" : "待核实"}
                  </p>
                </>
              )}
              {(pending
                ? due
                : dates.filter(
                    (date) => Date.parse(g.day) - Date.parse(date) < range * 86400000 && g.days[date].close,
                  )
              ).map((date) => (
                <div className="grow-line" key={date}>
                  <span>
                    {date} · {g.days[date].declaredMissing ?? "未知"} 项未完成 ·{" "}
                    {g.days[date].start || "未填"} / {g.days[date].finish || "未填"}
                  </span>
                  <button
                    onClick={() => {
                      const n = prompt("当天家人提醒次数", String(g.days[date].count ?? 0));
                      if (n !== null && n.trim()) refresh({ action: "confirm", date, count: Number(n) });
                    }}
                  >
                    {g.days[date].count === undefined ? "确认提醒次数" : g.days[date].count + " 次提醒"}
                  </button>
                </div>
              ))}
              {!pending && <History g={g} />}
              <button onClick={() => refresh()}>刷新记录</button>
            </>
          )}{" "}
        </fieldset>
      )}
    </details>
  );
}

export function GrowthReport({ g, range }: any) {
  const rows = g.stats.slice(0, range);
  const observed = rows.filter((r: any) => r.observed && !r.leave);
  const confirmed = observed.filter((r: any) => Number.isInteger(r.count));
  const ratio = (n: number, total: number) =>
    total ? n + "/" + total + "（" + Math.round((100 * n) / total) + "%）" : "暂无样本";
  const issues = observed.flatMap((x: any) => x.issues);
  const tracked = new Map<string, Set<string>>();
  let repeats = 0,
    opportunities = 0;
  for (const row of [...observed].reverse()) {
    const reasons = row.reasons || [];
    for (const key of new Set<string>([...(row.opportunities || []), ...row.issues])) {
      const known = tracked.get(key);
      if (known && (!row.issues.includes(key) || reasons.some((r: any) => r.key === key))) {
        opportunities++;
        if (reasons.some((r: any) => r.key === key && known.has(r.reason))) repeats++;
      }
    }
    for (const r of reasons) {
      if (!tracked.has(r.key)) tracked.set(r.key, new Set());
      tracked.get(r.key)!.add(r.reason);
    }
  }
  const plans = g.plans.filter(
    (x: any) => observed.some((r: any) => r.date === x.date) && !x.disputed && x.state !== "已核对",
  );
  const verified = plans.filter((x: any) => x.verifiedAt);
  const sum = (key: string) => observed.reduce((n: number, r: any) => n + (r[key] || 0), 0);
  return (
    <details>
      <summary>
        统计依据 · {observed.length} 天有记录，{rows.filter((x: any) => !x.observed && !x.leave).length}{" "}
        天缺记录
      </summary>
      <p>
        自主发起{" "}
        {ratio(confirmed.filter((x: any) => !x.count && x.start === "自己想起").length, confirmed.length)}
        　自主收尾{" "}
        {ratio(
          confirmed.filter((x: any) => !x.count && x.finish === "自己想起" && x.close).length,
          confirmed.length,
        )}
      </p>
      <p>
        核实漏交 / 审核通过 {ratio(sum("missed"), sum("accepted"))}　已核实改进{" "}
        {ratio(verified.filter((x: any) => x.state === "已改进").length, verified.length)}
      </p>
      <p>重点复盘（已匹配记录） {ratio(sum("reviewed"), issues.length)}</p>
      <p>
        同项同原因重复失分 {ratio(repeats, opportunities)} · 只比较有记录的后续机会。未匹配原因{" "}
        {issues.length - sum("reviewed")} 项，暂不判断重复。
      </p>
      {rows.map((x: any) => (
        <p key={x.date}>
          {x.date} · {x.reasons?.map((r: any) => r.topic + " / " + r.reason).join("、")}{" "}
          {x.leave
            ? "请假"
            : !x.observed
              ? "无记录"
              : "通过 " +
                x.accepted +
                "，漏交 " +
                x.missed +
                "，提醒 " +
                (x.count ?? "未核实") +
                "，问题 " +
                x.issues.length}
        </p>
      ))}
    </details>
  );
}
