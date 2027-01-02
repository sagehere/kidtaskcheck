import { petLines } from "../src/PetSpeech";
import { renderToStaticMarkup } from "react-dom/server";
import { it, expect } from "vitest";
import { Growth, GrowthReport, PocketPartner } from "../src/Growth";

const render = (state: any = {}, overrides: any = {}) => {
  const growth = {
    day: "2027-01-01",
    clock: "18:00",
    end: "20:00",
    d: { marks: {} },
    slots: [],
    plans: [],
    settings: { groups: {} },
    pets: [],
    makeups: [],
    yesterdayTasks: [],
    ...state,
  };
  const dash = { growth, rewards: [], tasks: [], ...overrides };
  return renderToStaticMarkup(<><Growth dash={dash} house={false} reload={() => {}} /><PocketPartner g={growth} childId="test" /></>);
};
it("C03 groups five equivalent reviews and excludes reversed ledger entries and spending", () => {
  const items = [
    { amount: -5, source_type: "task_required_penalty", sourceLabel: "冲回", reversed: 1 },
    { amount: -2, source_type: "criticism", sourceLabel: "已撤销", revoked_at: "now" },
    { amount: -3, source_type: "reward", sourceLabel: "兑换" },
  ];
  const html = render(
    {settings:{off:true,groups:{}}},
    {
      dailyReview: { items },
      tasks: Array.from({ length: 5 }, () => ({ title: "阅读", submissionStatus: "rejected" })),
    },
  );
  expect(html).toContain("建议复盘 · 阅读</p>");
  for (const label of ["冲回", "已撤销", "兑换"]) expect(html).not.toContain(label);
});
it("C01 E03 keeps the pet shortcut but moves wish and diary out of today", () => {
  const html = render(
    { active: "猫", pets: [{ id: "猫", name: "奶糖", level: 1 }], settings: { ai: true, groups: {} }, wear: {} },
    { rewards: [{ title: "周末", cost_points: 200, isPinned: true }], balance: 156 },
  );
  expect(html).not.toContain("44 分");
  expect(html).not.toContain("伙伴成长日记");
  expect(html).toContain("奶糖 · 伙伴互动");
});
it("E04 keeps missing observations separate and shows sources", () => {
  const stats = Array.from({ length: 7 }, (_, i) => ({
    date: "2027-01-0" + (i + 1),
    issues: [],
    observed: i < 5,
    count: i < 4 ? 0 : undefined,
    finish: i < 3 ? "自己想起" : "家人提醒",
    accepted: 1,
    missed: 0,
    close: true,
    leave: i === 6,
  }));
  const html = renderToStaticMarkup(<GrowthReport g={{ stats, plans: [] }} range={7} />);
  expect(html).toContain("3/4（75%）");
  expect(html).toContain("1 天缺记录");
  expect(html).toContain("请假");
  expect(html).toContain("暂无样本");
});
it("E04 counts the same cause only and excludes unresolved losses", () => {
  const stats = ["忘记", "时间不够", "忘记", null]
    .map((reason, i) => ({
      date: String(i),
      observed: true,
      issues: ["read"],
      opportunities: ["read"],
      reviewed: reason ? 1 : 0,
      reasons: reason ? [{ key: "read", reason }] : [],
    }))
    .reverse();
  const html = renderToStaticMarkup(<GrowthReport g={{ stats, plans: [] }} range={7} />);
  expect(html).toContain("1/2（50%）");
  expect(html).toContain("未匹配原因 1 项");
});

it("shows the correct companion artwork on both sides of every evolution threshold", () => {
  const levels = [1, 6, 16, 31, 51, 81, 101];
  for (const [id, file] of Object.entries({ 猫: "cat", 狗: "dog", 兔: "rabbit", 狐: "fox", 熊猫: "panda", 龙: "dragon" })) {
    for (const [i, start] of levels.slice(0, -1).entries()) {
      for (const level of [start, levels[i + 1] - 1]) {
        const html = render({ active: id, pets: [{ id, name: "伙伴", level }], wear: {} });
        expect(html).toContain(`/pets/${file}-${start}.png`);
      }
    }
  }
});

it("hides the floating companion until adoption and when disabled by the parent", () => {
  expect(render()).not.toContain("pet-link");
  expect(render({
    active: "猫",
    pets: [{ id: "猫", name: "奶糖", level: 1 }],
    settings: { groups: {}, off: true },
  })).not.toContain("pet-link");
});

it("gives each species distinct petting and food responses without replacing unrelated notices", () => {
  const replies = new Set<string>();
  for (const kind of ["猫","狗","兔","狐","熊猫","龙"]) {
    const pats = petLines(kind, "pat");
    expect(new Set(pats).size).toBeGreaterThanOrEqual(6);
    pats.forEach(line=>replies.add(line));
    for (const food of ["苹果","胡萝卜","小蛋糕","豪华便当"]) {
      const choices = petLines(kind,"use",food,"食物");
      expect(new Set(choices).size).toBeGreaterThanOrEqual(8);
      choices.forEach(line=>replies.add(line));
    }
  }
  expect(replies.size).toBeGreaterThanOrEqual(74);
  expect(petLines("猫","use","小球","玩具",true)).not.toEqual(petLines("猫","use","小球","玩具"));
  expect(petLines("猫","goals")).toEqual([]);
});
