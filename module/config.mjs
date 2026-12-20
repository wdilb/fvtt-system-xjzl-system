export const XJZL = {};

// 1. 功法品阶
XJZL.tiers = {
  1: "XJZL.Tiers.1",
  2: "XJZL.Tiers.2",
  3: "XJZL.Tiers.3"
};

// 2. 武学分类
XJZL.wuxueCategories = {
  wuxue: "XJZL.Wuxue.CategoryList.wuxue",
  sanshou: "XJZL.Wuxue.CategoryList.sanshou",
  qinggong: "XJZL.Wuxue.CategoryList.qinggong",
  zhenfa: "XJZL.Wuxue.CategoryList.zhenfa"
};

// 3. 招式类型
XJZL.moveTypes = {
  real: "XJZL.Wuxue.Type.real",
  feint: "XJZL.Wuxue.Type.feint",
  qi: "XJZL.Wuxue.Type.qi",
  stance: "XJZL.Wuxue.Type.stance",
  counter: "XJZL.Wuxue.Type.counter"
  // ultimate: "XJZL.Wuxue.Type.ultimate"  把绝招从招式类型中移除
};

// 3.1 施展动作枚举（运行期稳定英文 key -> 本地化键）
XJZL.castActions = {
  swift: "XJZL.ActionCost.Swift",
  minor: "XJZL.ActionCost.Minor",
  major: "XJZL.ActionCost.Major",
  charge: "XJZL.ActionCost.Charge",
  full: "XJZL.ActionCost.Full",
  reaction: "XJZL.ActionCost.Reaction",
  free: "XJZL.ActionCost.Free"
};

// 3.2 武学编辑器动作消耗标准候选项（兼容等级公式输入）
XJZL.actionCostChoices = [
  "简要动作",
  "次要动作",
  "主要动作",
  "蓄力动作",
  "全回合动作",
  "反应动作",
  "无"
];

// 4. 属性 (通用)
XJZL.elements = {
  none: "XJZL.Elements.None",
  taiji: "XJZL.Elements.Taiji",
  yin: "XJZL.Elements.Yin",
  yang: "XJZL.Elements.Yang",
  gang: "XJZL.Elements.Gang",
  rou: "XJZL.Elements.Rou"
};

// 5. 角色属性 (对应 system.stats.xxx)
XJZL.attributes = {
  liliang: "XJZL.Stats.Liliang",
  shenfa: "XJZL.Stats.Shenfa",
  tipo: "XJZL.Stats.Tipo",
  neixi: "XJZL.Stats.Neixi",
  qigan: "XJZL.Stats.Qigan",
  shencai: "XJZL.Stats.Shencai",
  wuxing: "XJZL.Stats.Wuxing"
};

// 6. 武器类型 (对应 Character 的 weaponRanks)
XJZL.weaponTypes = {
  unarmed: "XJZL.Combat.Rank.Unarmed",
  sword: "XJZL.Combat.Rank.Sword",
  blade: "XJZL.Combat.Rank.Blade",
  staff: "XJZL.Combat.Rank.Staff",
  dagger: "XJZL.Combat.Rank.Dagger",
  hidden: "XJZL.Combat.Rank.Hidden",
  instrument: "XJZL.Combat.Rank.Instrument",
  special: "XJZL.Combat.Rank.Special",
  none: "XJZL.Combat.Rank.None"
};

// 6.1 子武器类型按大类分组，中文值同时用于存储与显示，空串表示无子类型。
XJZL.weaponSubtypes = {
  sword: ["单剑", "双剑", "重剑", "双手剑"],
  blade: ["单刀", "双刀", "斧钺", "弯刀", "横刀"],
  staff: ["短棍", "长棍", "长枪", "双棍"],
  dagger: ["单刺", "双刺", "尺", "扇", "笔"],
  hidden: ["飞镖", "飞刀", "针", "弹丸", "特殊暗器"],
  special: ["弓", "锤", "鞭钩", "其他奇门"],
  unarmed: ["拳掌", "指法", "腿法"],
  instrument: ["琴", "箫笛", "琵琶", "二胡", "喇叭", "锣鼓", "铃铛"]
};

// 7. 特效触发时机
XJZL.effectTriggers = {
  hit: "XJZL.Wuxue.Trigger.Hit",       // 命中时
  use: "XJZL.Wuxue.Trigger.Use",       // 使用时(无论命中)
  crit: "XJZL.Wuxue.Trigger.Crit",     // 暴击时
  parry: "XJZL.Wuxue.Trigger.Parry",   // 格挡成功时
  kill: "XJZL.Wuxue.Trigger.Kill"      // 击杀时
};

// 8. 特效目标
XJZL.effectTargets = {
  self: "XJZL.Wuxue.Target.Self",      // 自己
  target: "XJZL.Wuxue.Target.Target"   // 敌方/目标
};

// 9. 防具部位/类型
XJZL.armorTypes = {
  head: "XJZL.Armor.Type.Head",       // 头饰
  top: "XJZL.Armor.Type.Top",         // 上衣
  bottom: "XJZL.Armor.Type.Bottom",   // 下衣
  shoes: "XJZL.Armor.Type.Shoes",     // 鞋子
  ring: "XJZL.Armor.Type.Ring",       // 戒指
  earring: "XJZL.Armor.Type.Earring", // 耳环
  necklace: "XJZL.Armor.Type.Necklace",// 项链
  accessory: "XJZL.Armor.Type.Accessory" // 饰品
};

// 10. 穴位列表 (用于遍历和UI显示)
XJZL.acupoints = {
  // 十二正经
  hand_shaoyin: "XJZL.Jingmai.Hand_shaoyin",
  foot_shaoyin: "XJZL.Jingmai.Foot_shaoyin",
  hand_shaoyang: "XJZL.Jingmai.Hand_shaoyang",
  foot_shaoyang: "XJZL.Jingmai.Foot_shaoyang",
  hand_jueyin: "XJZL.Jingmai.Hand_jueyin",
  foot_jueyin: "XJZL.Jingmai.Foot_jueyin",
  hand_yangming: "XJZL.Jingmai.Hand_yangming",
  foot_yangming: "XJZL.Jingmai.Foot_yangming",
  hand_taiyin: "XJZL.Jingmai.Hand_taiyin",
  foot_taiyin: "XJZL.Jingmai.Foot_taiyin",
  hand_taiyang: "XJZL.Jingmai.Hand_taiyang",
  foot_taiyang: "XJZL.Jingmai.Foot_taiyang"
};

// 11. 消耗品类型
XJZL.consumableTypes = {
  medicine: "XJZL.Consumable.Type.Medicine", // 药品
  poison: "XJZL.Consumable.Type.Poison",     // 毒药
  tea: "XJZL.Consumable.Type.Tea",           // 茶叶
  food: "XJZL.Consumable.Type.Food",         // 佳肴
  wine: "XJZL.Consumable.Type.Wine",         // 美酒
  other: "XJZL.Consumable.Type.Other"        // 其他
};

// 12. 物品品质
XJZL.qualities = {
  0: "XJZL.Qualities.0", // 凡
  1: "XJZL.Qualities.1", // 铜
  2: "XJZL.Qualities.2", // 银
  3: "XJZL.Qualities.3", // 金
  4: "XJZL.Qualities.4"  // 玉
};

// 13. 伤害类型
XJZL.damageTypes = {
  waigong: "XJZL.Damage.Waigong", // 外功 (需命中)
  neigong: "XJZL.Damage.Neigong", // 内功 (需命中)
  bleed: "XJZL.Damage.Bleed",     // 流血 (必中)
  poison: "XJZL.Damage.Poison",   // 毒素 (必中)
  mental: "XJZL.Damage.Mental",   // 精神 (必中)
  fire: "XJZL.Damage.Fire",       // 火焰 (必中)
  liushi: "XJZL.Damage.Liushi",   // 流失 (真实伤害)
  none: "XJZL.Damage.None"  // 无(用于气招等地方)
};

// 14. 技能列表 (本地化映射)
XJZL.skills = {
  // 力量系
  jiaoli: "XJZL.Skills.Jiaoli",
  zhengtuo: "XJZL.Skills.Zhengtuo",
  paozhi: "XJZL.Skills.Paozhi",
  qinbao: "XJZL.Skills.Qinbao",
  // 身法系
  qianxing: "XJZL.Skills.Qianxing",
  qiaoshou: "XJZL.Skills.Qiaoshou",
  qinggong: "XJZL.Skills.Qinggong",
  mashu: "XJZL.Skills.Mashu",
  // 体魄系
  renxing: "XJZL.Skills.Renxing",
  biqi: "XJZL.Skills.Biqi",
  rennai: "XJZL.Skills.Rennai",
  ningxue: "XJZL.Skills.Ningxue",
  // 内息系
  liaoshang: "XJZL.Skills.Liaoshang",
  chongxue: "XJZL.Skills.Chongxue",
  lianxi: "XJZL.Skills.Lianxi",
  duqi: "XJZL.Skills.Duqi",
  // 气感系
  dianxue: "XJZL.Skills.Dianxue",
  zhuizong: "XJZL.Skills.Zhuizong",
  tancha: "XJZL.Skills.Tancha",
  dongcha: "XJZL.Skills.Dongcha",
  // 神采系
  jiaoyi: "XJZL.Skills.Jiaoyi",
  qiman: "XJZL.Skills.Qiman",
  shuofu: "XJZL.Skills.Shuofu",
  dingli: "XJZL.Skills.Dingli",
  // 悟性系
  wuxue: "XJZL.Skills.Wuxue",
  jianding: "XJZL.Skills.Jianding",
  bagua: "XJZL.Skills.Bagua",
  shili: "XJZL.Skills.Shili"
};

// 15. 技艺列表
XJZL.arts = {
  duanzao: "XJZL.Arts.Duanzao", // 锻造
  chengyi: "XJZL.Arts.Chengyi", // 成衣
  zhibao: "XJZL.Arts.Zhibao",   // 制宝
  pengren: "XJZL.Arts.Pengren", // 烹饪
  yishu: "XJZL.Arts.Yishu",     // 医术
  dushu: "XJZL.Arts.Dushu",     // 毒术
  chadao: "XJZL.Arts.Chadao",   // 茶道
  jiuyi: "XJZL.Arts.Jiuyi",     // 酒艺
  shuxie: "XJZL.Arts.Shuxie",   // 书写
  zuohua: "XJZL.Arts.Zuohua",   // 作画
  yanzou: "XJZL.Arts.Yanzou",   // 演奏
  qishu: "XJZL.Arts.Qishu",     // 棋术
  fofa: "XJZL.Arts.Fofa",       // 佛法
  daofa: "XJZL.Arts.Daofa",     // 道法
  biaoyan: "XJZL.Arts.Biaoyan", // 表演
  qitao: "XJZL.Arts.Qitao",     // 乞讨
  yushou: "XJZL.Arts.Yushou",   // 驭兽
  nongshi: "XJZL.Arts.Nongshi"  // 农事
};

// 16. 技艺身份配置 (Art Identities)
XJZL.artIdentities = {
  // === 锻造 ===
  duanzao: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc" },
    { level: 3, titleKey: "3.Title", descKey: "3.Desc", bonuses: { "stats.liliang": 5 } }, // 力量+5
    { level: 5, titleKey: "5.Title", descKey: "5.Desc" },
    { level: 7, titleKey: "7.Title", descKey: "7.Desc", bonuses: { "arts.duanzao.checkMod": 2 } }, // 锻造+2
    {
      level: 10, titleKey: "10.Title", descKey: "10.Desc", bonuses: {
        "combat.weaponRanks.sword.mod": 1, "combat.weaponRanks.blade.mod": 1,
        "combat.weaponRanks.staff.mod": 1, "combat.weaponRanks.dagger.mod": 1,
        "combat.weaponRanks.hidden.mod": 1, "combat.weaponRanks.unarmed.mod": 1,
        "combat.weaponRanks.instrument.mod": 1, "combat.weaponRanks.special.mod": 1
      }
    } // 全武器等级+1
  ],
  // === 成衣 ===
  chengyi: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc", bonuses: { "arts.chengyi.checkMod": 1 } }, // 成衣+1
    { level: 3, titleKey: "3.Title", descKey: "3.Desc" },
    { level: 5, titleKey: "5.Title", descKey: "5.Desc", bonuses: { "stats.shenfa": 5 } }, // 身法+5
    { level: 7, titleKey: "7.Title", descKey: "7.Desc" },
    { level: 10, titleKey: "10.Title", descKey: "10.Desc" }
  ],
  // === 制宝 ===
  zhibao: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc" },
    { level: 3, titleKey: "3.Title", descKey: "3.Desc", bonuses: { "stats.shenfa": 5 } }, // 身法+5
    { level: 5, titleKey: "5.Title", descKey: "5.Desc" },
    { level: 7, titleKey: "7.Title", descKey: "7.Desc" },
    { level: 10, titleKey: "10.Title", descKey: "10.Desc" }
  ],
  // === 烹饪 ===
  pengren: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc" },
    { level: 3, titleKey: "3.Title", descKey: "3.Desc", bonuses: { "stats.tipo": 5 } }, // 体魄+5
    { level: 5, titleKey: "5.Title", descKey: "5.Desc", bonuses: { "combat.weaponRanks.blade.r2Bonus": 1, "combat.weaponRanks.dagger.r2Bonus": 1 } }, // 刀/匕首+1
    { level: 7, titleKey: "7.Title", descKey: "7.Desc", bonuses: { "arts.pengren.checkMod": 2 } }, // 烹饪+2
    { level: 10, titleKey: "10.Title", descKey: "10.Desc" }
  ],
  // === 医术 ===
  yishu: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc" },
    { level: 3, titleKey: "3.Title", descKey: "3.Desc" },
    { level: 5, titleKey: "5.Title", descKey: "5.Desc", bonuses: { "stats.qigan": 5 } }, // 气感+5
    { level: 7, titleKey: "7.Title", descKey: "7.Desc", bonuses: { "arts.yishu.checkMod": 2 } }, // 医术+2
    { level: 10, titleKey: "10.Title", descKey: "10.Desc", bonuses: { "arts.yishu.checkMod": 1 } } // 医术+1
  ],
  // === 毒术 ===
  dushu: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc", bonuses: { "arts.dushu.checkMod": 2 } }, // 毒术+2
    { level: 3, titleKey: "3.Title", descKey: "3.Desc" },
    { level: 5, titleKey: "5.Title", descKey: "5.Desc" },
    { level: 7, titleKey: "7.Title", descKey: "7.Desc" },
    { level: 10, titleKey: "10.Title", descKey: "10.Desc" }
  ],
  // === 茶道 ===
  chadao: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc" },
    { level: 3, titleKey: "3.Title", descKey: "3.Desc", bonuses: { "arts.chadao.checkMod": 1 } }, // 茶道+1
    { level: 5, titleKey: "5.Title", descKey: "5.Desc", bonuses: { "arts.chadao.checkMod": 2 } }, // 茶道+2
    { level: 7, titleKey: "7.Title", descKey: "7.Desc" },
    { level: 10, titleKey: "10.Title", descKey: "10.Desc" }
  ],
  // === 酒艺 ===
  jiuyi: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc" },
    { level: 3, titleKey: "3.Title", descKey: "3.Desc", bonuses: { "stats.tipo": 5 } }, // 体魄+5
    { level: 5, titleKey: "5.Title", descKey: "5.Desc", bonuses: { "resources.alcohol.bonus": 20 } }, // 酒量+20
    { level: 7, titleKey: "7.Title", descKey: "7.Desc" },
    { level: 10, titleKey: "10.Title", descKey: "10.Desc" }
  ],
  // === 书写 ===
  shuxie: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc", bonuses: { "skills.shuofu.mod": 1 } }, // 说服+1
    { level: 3, titleKey: "3.Title", descKey: "3.Desc" },
    { level: 5, titleKey: "5.Title", descKey: "5.Desc" },
    { level: 7, titleKey: "7.Title", descKey: "7.Desc" },
    { level: 10, titleKey: "10.Title", descKey: "10.Desc" }
  ],
  // === 作画 ===
  zuohua: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc" },
    { level: 3, titleKey: "3.Title", descKey: "3.Desc" }, // 易容检定暂无直接对应属性，暂不自动
    { level: 5, titleKey: "5.Title", descKey: "5.Desc" },
    { level: 7, titleKey: "7.Title", descKey: "7.Desc" },
    { level: 10, titleKey: "10.Title", descKey: "10.Desc" } // 招式伤害暂不自动
  ],
  // === 演奏 ===
  yanzou: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc" }, // 抱谱童子
    { level: 3, titleKey: "3.Title", descKey: "3.Desc", bonuses: { "combat.weaponRanks.instrument.r2Bonus": 1 } }, // 乐坊师傅
    { level: 5, titleKey: "5.Title", descKey: "5.Desc" }, // 正音乐令 (修为减少需手动)
    { level: 7, titleKey: "7.Title", descKey: "7.Desc" }, // 宫廷司乐 (乐器通用需手动)
    { level: 10, titleKey: "10.Title", descKey: "10.Desc" } // 妙音乐仙 (天籁之音需手动)
  ],
  // === 棋术 ===
  qishu: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc" },
    { level: 3, titleKey: "3.Title", descKey: "3.Desc" },
    { level: 5, titleKey: "5.Title", descKey: "5.Desc", bonuses: { "arts.qishu.checkMod": 2 } }, // 棋术+2
    { level: 7, titleKey: "7.Title", descKey: "7.Desc" },
    { level: 10, titleKey: "10.Title", descKey: "10.Desc" }
  ],
  // === 佛法 ===
  fofa: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc" },
    { level: 3, titleKey: "3.Title", descKey: "3.Desc" },
    { level: 5, titleKey: "5.Title", descKey: "5.Desc" },
    { level: 7, titleKey: "7.Title", descKey: "7.Desc" },
    { level: 10, titleKey: "10.Title", descKey: "10.Desc", bonuses: { "arts.fofa.checkMod": 1 } } // 佛法+1
  ],
  // === 道法 ===
  daofa: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc" },
    { level: 3, titleKey: "3.Title", descKey: "3.Desc", bonuses: { "arts.daofa.checkMod": 1 } }, // 道法+1
    { level: 5, titleKey: "5.Title", descKey: "5.Desc" },
    { level: 7, titleKey: "7.Title", descKey: "7.Desc" },
    { level: 10, titleKey: "10.Title", descKey: "10.Desc" }
  ],
  // === 表演 ===
  biaoyan: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc" },
    { level: 3, titleKey: "3.Title", descKey: "3.Desc" },
    { level: 5, titleKey: "5.Title", descKey: "5.Desc", bonuses: { "arts.biaoyan.checkMod": 2 } }, // 表演+2
    { level: 7, titleKey: "7.Title", descKey: "7.Desc" },
    { level: 10, titleKey: "10.Title", descKey: "10.Desc", bonuses: { "stats.shencai": 10 } } // 神采+10
  ],
  // === 乞讨 ===
  qitao: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc" },
    { level: 3, titleKey: "3.Title", descKey: "3.Desc" },
    { level: 5, titleKey: "5.Title", descKey: "5.Desc", bonuses: { "arts.biaoyan.checkMod": 2 } }, // 表演+2
    { level: 7, titleKey: "7.Title", descKey: "7.Desc" },
    { level: 10, titleKey: "10.Title", descKey: "10.Desc", bonuses: { "stats.shencai": 10 } } // 神采+10
  ],
  // === 驭兽 ===
  yushou: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc" },
    { level: 3, titleKey: "3.Title", descKey: "3.Desc" },
    { level: 5, titleKey: "5.Title", descKey: "5.Desc" },
    { level: 7, titleKey: "7.Title", descKey: "7.Desc" },
    { level: 10, titleKey: "10.Title", descKey: "10.Desc" }
  ],
  // === 农事 ===
  nongshi: [
    { level: 1, titleKey: "1.Title", descKey: "1.Desc" },
    { level: 3, titleKey: "3.Title", descKey: "3.Desc" },
    { level: 5, titleKey: "5.Title", descKey: "5.Desc", bonuses: { "arts.nongshi.checkMod": 2 } }, // 农事+2
    { level: 7, titleKey: "7.Title", descKey: "7.Desc" },
    { level: 10, titleKey: "10.Title", descKey: "10.Desc" }
  ]
};

// 17. 技艺身份配置 (Art Identities)
XJZL.disabilityTable = [
  { min: 1, max: 1, key: "1" },
  { min: 2, max: 2, key: "2" },
  { min: 3, max: 6, key: "3_6" },
  { min: 7, max: 14, key: "7_14" },
  { min: 15, max: 16, key: "15_16" },
  { min: 17, max: 18, key: "17_18" },
  { min: 19, max: 20, key: "19_20" },
  { min: 21, max: 23, key: "21_23" },
  { min: 24, max: 25, key: "24_25" },
  { min: 26, max: 29, key: "26_29" },
  { min: 30, max: 34, key: "30_34" },
  { min: 35, max: 35, key: "35" },
  { min: 36, max: 39, key: "36_39" },
  { min: 40, max: 50, key: "40_50" },
  { min: 51, max: 51, key: "51" },
  { min: 52, max: 54, key: "52_54" },
  { min: 55, max: 55, key: "55" },
  { min: 56, max: 59, key: "56_59" },
  { min: 60, max: 62, key: "60_62" },
  { min: 63, max: 65, key: "63_65" },
  { min: 66, max: 66, key: "66" },
  { min: 67, max: 68, key: "67_68" },
  { min: 69, max: 70, key: "69_70" },
  { min: 71, max: 74, key: "71_74" },
  { min: 75, max: 79, key: "75_79" },
  { min: 80, max: 80, key: "80" },
  { min: 81, max: 95, key: "81_95" },
  { min: 96, max: 98, key: "96_98" },
  { min: 99, max: 99, key: "99" },
  { min: 100, max: 100, key: "100" }
];

// 18. 野兽品级
XJZL.creatureTypes = {
  fan: "XJZL.Creature.Types.Fan",
  meng: "XJZL.Creature.Types.Meng",
  zhen: "XJZL.Creature.Types.Zhen"
};

// 19. 性别定义
XJZL.genders = {
  "male": "XJZL.Info.Genders.Male",
  "female": "XJZL.Info.Genders.Female"
};

// 20. 门派定义
XJZL.sects = {
  "none": "XJZL.Sect.None",
  "zhengqizong": "XJZL.Sect.ZhengQiZong",
  "zhenwujiao": "XJZL.Sect.ZhenWuJiao",
  "wanfosi": "XJZL.Sect.WanFoSi",
  "xiaoyaopai": "XJZL.Sect.XiaoYaoPai",
  "qingtianmen": "XJZL.Sect.QingTianMen",
  "emeipai": "XJZL.Sect.EMeiPai",
  "huashanpai": "XJZL.Sect.HuaShanPai",
  "tangmen": "XJZL.Sect.TangMen",
  "mingjiao": "XJZL.Sect.MingJiao",
  "gaibang": "XJZL.Sect.GaiBang",
  "fenghuayuan": "XJZL.Sect.FengHuaYuan",
  "liushanmen": "XJZL.Sect.LiuShanMen",
  "jiangnange": "XJZL.Sect.JiangNanGe",
  "shenfengbang": "XJZL.Sect.ShenFengBang",
  "sihaibiaomeng": "XJZL.Sect.SiHaiBiaoMeng",
  "jiangjunying": "XJZL.Sect.JiangJunYing",
  "wanshoushanzhuang": "XJZL.Sect.WanShouShanZhuang",
  "baicaoge": "XJZL.Sect.BaiCaoGe",
  "jianghushili": "XJZL.Sect.JiangHuShiLi"
};
// 20.1 门派介绍
XJZL.sectDescription = {
  "none": "XJZL.Sect.Desc.None",
  "zhengqizong": "XJZL.Sect.Desc.ZhengQiZong",
  "zhenwujiao": "XJZL.Sect.Desc.ZhenWuJiao",
  "wanfosi": "XJZL.Sect.Desc.WanFoSi",
  "xiaoyaopai": "XJZL.Sect.Desc.XiaoYaoPai",
  "qingtianmen": "XJZL.Sect.Desc.QingTianMen",
  "emeipai": "XJZL.Sect.Desc.EMeiPai",
  "huashanpai": "XJZL.Sect.Desc.HuaShanPai",
  "tangmen": "XJZL.Sect.Desc.TangMen",
  "mingjiao": "XJZL.Sect.Desc.MingJiao",
  "gaibang": "XJZL.Sect.Desc.GaiBang",
  "fenghuayuan": "XJZL.Sect.Desc.FengHuaYuan",
  "liushanmen": "XJZL.Sect.Desc.LiuShanMen",
  "jiangnange": "XJZL.Sect.Desc.JiangNanGe",
  "shenfengbang": "XJZL.Sect.Desc.ShenFengBang",
  "sihaibiaomeng": "XJZL.Sect.Desc.SiHaiBiaoMeng",
  "jiangjunying": "XJZL.Sect.Desc.JiangJunYing",
  "wanshoushanzhuang": "XJZL.Sect.Desc.WanShouShanZhuang",
  "baicaoge": "XJZL.Sect.Desc.BaiCaoGe",
  "jianghushili": "XJZL.Sect.Desc.JiangHuShiLi"
};
// 20.5 江湖势力二级分类 (Sub-Sects)
XJZL.subSects = {
  "none": "XJZL.SubSect.None",
  "qinwangfu": "XJZL.SubSect.QinWangFu",         // 秦王府
  "shenjia": "XJZL.SubSect.ShenJia",             // 沈家
  "xujia": "XJZL.SubSect.XuJia",                 // 徐家
  "dongfang": "XJZL.SubSect.DongFang",           // 东方世家
  "tianyanmen": "XJZL.SubSect.TianYanMen",       // 天阉门
  "huashendian": "XJZL.SubSect.HuaShenDian",     // 花神殿
  "gumu": "XJZL.SubSect.GuMu",                   // 活死人墓
  "bixiaodao": "XJZL.SubSect.BiXiaoDao",         // 碧箫岛
  "shishenfu": "XJZL.SubSect.ShiShenFu",         // 食神府
  "canglanpai": "XJZL.SubSect.CangLanPai",       // 沧澜派
  "caobang": "XJZL.SubSect.CaoBang",             // 漕帮
  "yanwanglou": "XJZL.SubSect.YanWangLou",       // 阎王楼
  "miaomiao": "XJZL.SubSect.MiaoMiao",           // 圣火喵喵教
  "dabeisi": "XJZL.SubSect.DaBeiSi",             // 大悲寺
  "wudujiao": "XJZL.SubSect.WuDuJiao",           // 五毒教
  "mingguizong": "XJZL.SubSect.MingGuiZong",     // 明鬼宗
  "qianmen": "XJZL.SubSect.QianMen",             // 千门
  "luoshenjiao": "XJZL.SubSect.LuoShenJiao",     // 洛神教
  "gongjia": "XJZL.SubSect.GongJia",             // 宫家
  "wuyuemeng": "XJZL.SubSect.WuYueMeng",         // 五岳盟
  "qingcheng": "XJZL.SubSect.QingCheng",         // 青城派
  "beiyuan": "XJZL.SubSect.BeiYuan",             // 北元
  "dongying": "XJZL.SubSect.DongYing",           // 足利幕府(东瀛)
  "xiyang": "XJZL.SubSect.XiYang",               // 天主教会(西洋)
  "murong": "XJZL.SubSect.MuRong",               // 燕国(慕容氏)
  "duanshi": "XJZL.SubSect.DuanShi",             // 大理(段氏)
  "wuzu": "XJZL.SubSect.WuZu",                   // 巫族
  "nangong": "XJZL.SubSect.NanGong",             // 南宫
  "baihong": "XJZL.SubSect.BaiHong",             // 白虹剑派
  "tianchipai": "XJZL.SubSect.TianChiPai",       // 天池派
  "badaotang": "XJZL.SubSect.BaDaoTang",         // 霸刀堂
  "modaomen": "XJZL.SubSect.MoDaoMen",           // 魔刀门
  "hehuanpai": "XJZL.SubSect.HeHuanPai",         // 合欢派
  "zhenhunsi": "XJZL.SubSect.ZhenHunSi"          // 镇魂司
};

// 21. 态度
XJZL.attitudes = {
  "respect": "XJZL.Social.Attitude.Respect", // 敬重
  "disdain": "XJZL.Social.Attitude.Disdain" // 无视
};

// 22. 嗜好
XJZL.hobbies = {
  "weapon": "XJZL.Hobbies.Weapon", // 喜好兵器
  "clothes": "XJZL.Hobbies.Clothes", // 喜好华服
  "jewelry": "XJZL.Hobbies.Jewelry", // 喜好首饰
  "wxManual": "XJZL.Hobbies.WxManual",   // 喜好秘籍
  "sqManual": "XJZL.Hobbies.SqManual",   // 喜好秘籍
  "ngManual": "XJZL.Hobbies.NgManual",   // 喜好秘籍
  "jyManual": "XJZL.Hobbies.JyManual",   // 喜好秘籍
  "qizhen": "XJZL.Hobbies.Qizhen",   // 喜好奇珍
  "food": "XJZL.Hobbies.Food",       // 喜好美食
  "pills": "XJZL.Hobbies.Pills",     // 喜好丹药
  "money": "XJZL.Hobbies.Money",     // 喜好金银
  "beauty": "XJZL.Hobbies.Beauty",   // 喜好美色
  "antique": "XJZL.Hobbies.Antique"  // 喜好古玩
};

// 23. 特效/特性类型 (Trait Types)
XJZL.traitTypes = {
  general: "XJZL.Trait.Type.General",     // 通用特效
  weapon: "XJZL.Trait.Type.Weapon",       // 武器子类型
  damage: "XJZL.Trait.Type.Damage",       // 伤害特效
  defend: "XJZL.Trait.Type.Defend",       // 防御特效
  dot: "XJZL.Trait.Type.Dot"              // DOT特效
};


// 24. 系统状态标志 (逻辑开关)
// 用于处理那些buff/debuff上无法通过AE修改数值来实现的效果
// 用于 Actor.prepareDerivedData 中读取，以及 AE 效果配置
XJZL.statusFlags = {
  // --- A. 检定与对抗类  ---
  // attackAdvantage: "XJZL.Status.AttackAdvantage",                 // 攻击优势 (自身攻击检定取高)
  // attackDisadvantage: "XJZL.Status.AttackDisadvantage",           // 攻击劣势 (自身攻击检定取低)

  // grantAttackAdvantage: "XJZL.Status.GrantAttackAdvantage",       // 被攻击优势 (给予攻击者优势)
  // grantAttackDisadvantage: "XJZL.Status.GrantAttackDisadvantage", // 被攻击劣势 (给予攻击者劣势)

  // === 数值型优劣势计数器 ===
  // 逻辑：正数(+)代表优势，负数(-)代表劣势，0代表正常
  // 在 AE 中请使用 Mode 2 (ADD) 进行加减

  // 1. 自身攻击修正 (Self)
  // 含义：我攻击别人时，我的状态让我 [更容易(+)/更难(-)] 命中
  attackLevel: "XJZL.Status.AttackLevel",

  // 2. 被击修正 (Grant/Target)
  // 含义：别人攻击我时，我的状态让他 [更容易(+)/更难(-)] 命中
  // 例如：在这里写 +1，代表"空门大开"，任何打我的人获得 +1 优势
  grantAttackLevel: "XJZL.Status.GrantAttackLevel",

  // feintAdvantage: "XJZL.Status.FeintAdvantage",                   // 虚招对抗优势 (使用虚招时检定取高)
  // feintDisadvantage: "XJZL.Status.FeintDisadvantage",             // 虚招对抗劣势 (使用虚招时检定取低)

  // defendFeintAdvantage: "XJZL.Status.DefendFeintAdvantage",       // 被虚招优势 (抵抗虚招时检定取高)
  // defendFeintDisadvantage: "XJZL.Status.DefendFeintDisadvantage", // 被虚招劣势 (抵抗虚招时检定取低)

  // 1. 虚招施展/抵抗修正 (Feint Level)
  // 含义：自身在虚招对抗中的能力层级
  // - 攻方: 施展虚招时，正数=优势，负数=劣势
  // - 守方: 抵抗虚招时，正数=优势，负数=劣势 (对应之前的 feintAdvantage)
  feintLevel: "XJZL.Status.FeintLevel",

  // 2. 被虚招修正 (Grant/Target Feint Level)
  // 含义：作为目标时，给对手赋予的层级
  // - 攻方: (罕见) 如果攻方有此状态，守方看破获得优势
  // - 守方: (常见) 如果守方有此状态，攻方虚招获得优势 (对应之前的 defendFeintAdvantage)
  defendFeintLevel: "XJZL.Status.DefendFeintLevel",

  // --- B. 资源封锁类  ---
  noRecoverRage: "XJZL.Status.NoRecoverRage",     // 无法获得怒气 (怒气锁定)
  noRecoverNeili: "XJZL.Status.NoRecoverNeili",   // 无法获得内力 (内力锁定)
  noRecoverHP: "XJZL.Status.NoRecoverHP",         // 无法获得气血 (禁疗)
  noRageOnHit: "XJZL.Status.NoRageOnHit",         // 受击不回怒 (但主动攻击仍可回怒)

  // --- C. 行为限制类  ---
  // 在 Item.roll() 开头检测这些 Flag
  blockShiZhao: "XJZL.Status.BlockShiZhao",       // 无法施展实招
  blockXuZhao: "XJZL.Status.BlockXuZhao",         // 无法施展虚招
  blockQiZhao: "XJZL.Status.BlockQiZhao",         // 无法施展气招
  blockCounter: "XJZL.Status.BlockCounter",       // 无法施展反击
  blockUltimate: "XJZL.Status.BlockUltimate",     // 无法施展绝招
  blockStance: "XJZL.Status.BlockStance",         // 无法开启架招/防御姿态

  forceUnarmed: "XJZL.Status.ForceUnarmed",       // 只能施展徒手招式 (缴械)
  silence: "XJZL.Status.Silence",                 // 无法施展任何招式
  stun: "XJZL.Status.Stun",                       // 无法行动 (晕眩/定身)

  // --- D. 受击触发类 (Triggers - On Hit) ---
  // 在 Apply Damage 逻辑中检测
  bleedOnHit: "XJZL.Status.BleedOnHit",           // 受伤时流失气血
  wuxueBleedOnHit: "XJZL.Status.WuxueBleedOnHit",  // 仅受到内外功伤害时流失气血
  brokenDefense: "XJZL.Status.BrokenDefense", // 破甲 (防御归零)

  // --- E. 其他类  ---
  passiveBlock: "XJZL.Status.PassiveBlock",     // 被动格挡：即使未开启架招，基础格挡值依然生效
  ignoreArmorEffects: "XJZL.Status.IgnoreArmorEffects", // 防具无效
  unstable: "XJZL.Status.Unstable",             // 下盘不稳，速度减半
  forceSpeedZero: "XJZL.Status.ForceSpeedZero", // 速度归零 (禁足/定身)
  forceDodgeZero: "XJZL.Status.ForceDodgeZero", // 闪避归零 (禁足/定身)
  bloodLossLevel: "XJZL.Status.BloodLossLevel", // 失血层数
  mpCostMultiplier: "XJZL.Status.MpCostMultiplier", // 内力消耗额外倍率
  beastHitBonus: "XJZL.Status.BeastHitBonus", // 象王等野兽命中加值

  // --- F. 攻击穿透类 (Attacker Penetration) ---
  // 攻击者拥有此状态时，其攻击将获得对应效果
  ignoreBlock: "XJZL.Status.IgnoreBlock",       // 攻击无视格挡
  ignoreDefense: "XJZL.Status.IgnoreDefense",   // 攻击无视防御
  ignoreStance: "XJZL.Status.IgnoreStance",     // 攻击无视/不触发架招特效
  dyingTargetMpAbsorbOneToOne: "XJZL.Status.DyingTargetMpAbsorbOneToOne", // 对原已濒死目标的内力抵伤比例按 1:1（魍魉心诀）

  // --- G. 自动化回复/消耗 (Regen/Deplete) ---
  // 命名规则: regen + Resource + Timing
  // 值: 正数(回复), 负数(消耗)

  // 1. 回合开始 (Turn Start)
  regenHpTurnStart: "XJZL.Status.RegenHpTurnStart",
  regenMpTurnStart: "XJZL.Status.RegenMpTurnStart",
  regenRageTurnStart: "XJZL.Status.RegenRageTurnStart",
  takeBleedDamageTurnStart: "XJZL.Status.TakeBleedDamageTurnStart", // 回合初流血伤害

  // 2. 回合结束 (Turn End)
  regenHpTurnEnd: "XJZL.Status.RegenHpTurnEnd",
  regenMpTurnEnd: "XJZL.Status.RegenMpTurnEnd",
  regenRageTurnEnd: "XJZL.Status.RegenRageTurnEnd",

  // 3. 出招时 (On Attack) - 每次使用招式触发
  regenHpAttack: "XJZL.Status.RegenHpAttack",
  regenMpAttack: "XJZL.Status.RegenMpAttack",
  regenRageAttack: "XJZL.Status.RegenRageAttack"
};

// 25. 检定优劣势计数器 (Check Flags)
// 专门用于存储 rollAttributeTest 的修正 (key + "CheckLevel")
// 结构: { "liliangCheckLevel": "XJZL.Stats.Liliang", ... }
XJZL.checkFlags = {
  // 全局修正
  globalCheckLevel: "XJZL.Status.GlobalCheckLevel"
};

// 【自动化注入】
// 遍历属性和技能，自动生成 CheckLevel Flag
const _injectCheckFlags = (sourceObj) => {
  for (const [key, labelKey] of Object.entries(sourceObj)) {
    const flagKey = `${key}CheckLevel`;
    // 这里存 labelKey，方便 UI 显示时能翻译
    XJZL.checkFlags[flagKey] = labelKey;
  }
};

// 注入属性 (liliangCheckLevel...)
_injectCheckFlags(XJZL.attributes);
// 注入技能 (qiaoshouCheckLevel...)
_injectCheckFlags(XJZL.skills);
// 注入技艺
_injectCheckFlags(XJZL.arts);

/**
 * 通用状态效果配置
 * 这些效果会出现在 Token HUD 和 Smart Picker 中
 */
// module/config.mjs

XJZL.statusEffects = [
  // ====================================================
  // 1. 持续回合类 (Turn-based / Status)
  // ====================================================
  {
    id: "sielie",
    name: "XJZL.Status.Sielie", // 撕裂
    description: "XJZL.Status.SielieDesc",
    img: "systems/xjzl-system/assets/icons/ae/撕裂.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "sielie", stackable: false } },
    system: {
      changes: [
      { key: "flags.xjzl-system.wuxueBleedOnHit", type: "add", value: "10" }
    ]
    }
  },
  {
    id: "pojia",
    name: "XJZL.Status.Pojia", // 破甲
    description: "XJZL.Status.PojiaDesc",
    img: "systems/xjzl-system/assets/icons/ae/破甲.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "pojia", stackable: false } },
    system: {
      changes: [
      // 外功防御归零 -> 使用 OVERRIDE (5)
      { key: "flags.xjzl-system.brokenDefense", type: "override", value: "true" }
    ]
    }
  },
  {
    id: "bunu",
    name: "XJZL.Status.Bunu", // 不怒
    description: "XJZL.Status.BunuDesc",
    img: "systems/xjzl-system/assets/icons/ae/不怒.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "bunu", stackable: false } },
    system: {
      changes: [
      { key: "flags.xjzl-system.noRecoverRage", type: "override", value: "true" }
    ]
    }
  },
  {
    id: "jinxu",
    name: "XJZL.Status.Jinxu", // 禁虚
    description: "XJZL.Status.JinxuDesc",
    img: "systems/xjzl-system/assets/icons/ae/禁虚.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "jinxu", stackable: false } },
    system: {
      changes: [{ key: "flags.xjzl-system.blockXuZhao", type: "override", value: "true" }]
    }
  },
  {
    id: "jinshi",
    name: "XJZL.Status.Jinshi", // 禁实
    description: "XJZL.Status.JinshiDesc",
    img: "systems/xjzl-system/assets/icons/ae/禁实.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "jinshi", stackable: false } },
    system: {
      changes: [{ key: "flags.xjzl-system.blockShiZhao", type: "override", value: "true" }]
    }
  },
  {
    id: "jinfan",
    name: "XJZL.Status.Jinfan", // 禁反
    description: "XJZL.Status.JinfanDesc",
    img: "systems/xjzl-system/assets/icons/ae/禁反.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "jinfan", stackable: false } },
    system: {
      changes: [{ key: "flags.xjzl-system.blockCounter", type: "override", value: "true" }]
    }
  },
  {
    id: "jinqi",
    name: "XJZL.Status.Jinqi", // 禁气
    description: "XJZL.Status.JinqiDesc",
    img: "systems/xjzl-system/assets/icons/ae/禁气.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "jinqi", stackable: false } },
    system: {
      changes: [{ key: "flags.xjzl-system.blockQiZhao", type: "override", value: "true" }]
    }
  },
  {
    id: "jinjue",
    name: "XJZL.Status.Jinjue", // 禁绝
    description: "XJZL.Status.JinjueDesc",
    img: "systems/xjzl-system/assets/icons/ae/禁绝.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "jinjue", stackable: false } },
    system: {
      changes: [{ key: "flags.xjzl-system.blockUltimate", type: "override", value: "true" }]
    }
  },
  {
    id: "jinliao",
    name: "XJZL.Status.Jinliao", // 禁疗
    description: "XJZL.Status.JinliaoDesc",
    img: "systems/xjzl-system/assets/icons/ae/禁疗.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "jinliao", stackable: false } },
    system: {
      changes: [{ key: "flags.xjzl-system.noRecoverHP", type: "override", value: "true" }]
    }
  },
  {
    id: "qizhi",
    name: "XJZL.Status.Qizhi", // 气滞
    description: "XJZL.Status.QizhiDesc",
    img: "systems/xjzl-system/assets/icons/ae/气滞.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "qizhi", stackable: false } },
    system: {
      changes: [{ key: "flags.xjzl-system.noRecoverNeili", type: "override", value: "true" }]
    }
  },
  {
    id: "poyi",
    name: "XJZL.Status.Poyi", // 破衣
    description: "XJZL.Status.PoyiDesc",
    img: "systems/xjzl-system/assets/icons/ae/破衣.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "poyi", stackable: false } },
    system: {
      changes: [
      { key: "flags.xjzl-system.ignoreArmorEffects", type: "override", value: "true" }
    ]
    }
  },
  {
    id: "tuoli",
    name: "XJZL.Status.Tuoli", // 脱力
    description: "XJZL.Status.TuoliDesc",
    img: "systems/xjzl-system/assets/icons/ae/脱力.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "tuoli", stackable: false } },
    system: {
      changes: [
      { key: "system.combat.xuzhao", type: "add", value: "-3" },
      { key: "flags.xjzl-system.feintLevel", type: "add", value: "-1" }
    ]
    }
  },
  {
    id: "lianji",
    name: "XJZL.Status.Lianji", // 连击
    description: "XJZL.Status.LianjiDesc",
    img: "systems/xjzl-system/assets/icons/ae/连击.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "lianji", stackable: false } },
    system: {
      changes: []
    }
  },
  {
    id: "cuoluan",
    name: "XJZL.Status.Cuoluan", // 错乱
    description: "XJZL.Status.CuoluanDesc",
    img: "systems/xjzl-system/assets/icons/ae/错乱.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "cuoluan", stackable: false } },
    system: {
      changes: []
    }
  },
  {
    id: "jiaoxie",
    name: "XJZL.Status.Jiaoxie", // 缴械
    description: "XJZL.Status.JiaoxieDesc",
    img: "systems/xjzl-system/assets/icons/ae/缴械.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "jiaoxie", stackable: false } },
    system: {
      changes: [{ key: "flags.xjzl-system.forceUnarmed", type: "override", value: "true" }]
    }
  },

  // ====================================================
  // 2. 叠加层数类 (Stackable)
  // ====================================================
  {
    id: "yangxue",
    name: "XJZL.Status.Yangxue", // 养血
    description: "XJZL.Status.YangxueDesc",
    img: "systems/xjzl-system/assets/icons/ae/养血.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "yangxue", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "flags.xjzl-system.regenHpTurnEnd", type: "add", value: "10" }
    ]
    }
  },
  {
    id: "juqi",
    name: "XJZL.Status.Juqi", // 聚气
    description: "XJZL.Status.JuqiDesc",
    img: "systems/xjzl-system/assets/icons/ae/聚气.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "juqi", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "flags.xjzl-system.regenMpTurnEnd", type: "add", value: "5" }
    ]
    }
  },
  {
    id: "qixu",
    name: "XJZL.Status.Qixu", // 气虚
    description: "XJZL.Status.QixuDesc",
    img: "systems/xjzl-system/assets/icons/ae/气虚.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "qixu", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "flags.xjzl-system.regenMpTurnEnd", type: "add", value: "-5" }
    ]
    }
  },
  {
    id: "chengfeng",
    name: "XJZL.Status.Chengfeng", // 乘风
    description: "XJZL.Status.ChengfengDesc",
    img: "systems/xjzl-system/assets/icons/ae/乘风.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "chengfeng", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "system.combat.speed", type: "add", value: "1" }
    ]
    }
  },
  {
    id: "gangjin",
    name: "XJZL.Status.Gangjin", // 刚劲
    description: "XJZL.Status.GangjinDesc",
    img: "systems/xjzl-system/assets/icons/ae/刚劲.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "gangjin", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "system.combat.damages.gang.mod", type: "add", value: "5" }
    ]
    }
  },
  {
    id: "mianjin",
    name: "XJZL.Status.Mianjin", // 绵劲
    description: "XJZL.Status.MianjinDesc",
    img: "systems/xjzl-system/assets/icons/ae/绵劲.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "mianjin", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "system.combat.damages.rou.mod", type: "add", value: "5" }
    ]
    }
  },
  {
    id: "panshi",
    name: "XJZL.Status.Panshi", // 磐石
    description: "XJZL.Status.PanshiDesc",
    img: "systems/xjzl-system/assets/icons/ae/磐石.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "panshi", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "system.combat.block", type: "add", value: "5" }
    ]
    }
  },
  {
    id: "hushen",
    name: "XJZL.Status.Hushen", // 护身
    description: "XJZL.Status.HushenDesc",
    img: "systems/xjzl-system/assets/icons/ae/护身.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "hushen", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "system.combat.def_waigong", type: "add", value: "5" },
      { key: "system.combat.def_neigong", type: "add", value: "5" }
    ]
    }
  },
  {
    id: "xujin",
    name: "XJZL.Status.Xujin", // 蓄劲
    description: "XJZL.Status.XujinDesc",
    img: "systems/xjzl-system/assets/icons/ae/蓄劲.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "xujin", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "system.combat.crit_waigong", type: "add", value: "-1" },
      { key: "system.combat.crit_neigong", type: "add", value: "-1" }
    ]
    }
  },
  {
    id: "youyu",
    name: "XJZL.Status.Youyu", // 犹豫
    description: "XJZL.Status.YouyuDesc",
    img: "systems/xjzl-system/assets/icons/ae/犹豫.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "youyu", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "system.combat.crit_waigong", type: "add", value: "1" },
      { key: "system.combat.crit_neigong", type: "add", value: "1" }
    ]
    }
  },
  {
    id: "yanzhan",
    name: "XJZL.Status.Yanzhan", // 延展
    description: "XJZL.Status.YanzhanDesc",
    img: "systems/xjzl-system/assets/icons/ae/延展.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "yanzhan", stackable: true, maxStacks: 0 } },
    system: {
      changes: []
    }
  },
  {
    id: "yudun",
    name: "XJZL.Status.Yudun", // 愚钝
    description: "XJZL.Status.YudunDesc",
    img: "systems/xjzl-system/assets/icons/ae/愚钝.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "yudun", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "system.combat.xuzhao", type: "add", value: "-1" },
      { key: "system.combat.kanpo", type: "add", value: "-1" }
    ]
    }
  },
  {
    id: "shizhun",
    name: "XJZL.Status.Shizhun", // 失准
    description: "XJZL.Status.ShizhunDesc",
    img: "systems/xjzl-system/assets/icons/ae/失准.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "shizhun", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "system.combat.hit_waigong", type: "add", value: "-5" },
      { key: "system.combat.hit_neigong", type: "add", value: "-5" }
    ]
    }
  },
  {
    id: "yanli",
    name: "XJZL.Status.Yanli", // 眼力
    description: "XJZL.Status.YanliDesc",
    img: "systems/xjzl-system/assets/icons/ae/眼力.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "yanli", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "system.combat.hit_waigong", type: "add", value: "5" },
      { key: "system.combat.hit_neigong", type: "add", value: "5" }
    ]
    }
  },
  {
    id: "qingling",
    name: "XJZL.Status.Qingling", // 轻灵
    description: "XJZL.Status.QinglingDesc",
    img: "systems/xjzl-system/assets/icons/ae/轻灵.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "qingling", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "system.combat.dodge", type: "add", value: "5" }
    ]
    }
  },
  {
    id: "benzhuo",
    name: "XJZL.Status.Benzhuo", // 笨拙
    description: "XJZL.Status.BenzhuoDesc",
    img: "systems/xjzl-system/assets/icons/ae/笨拙.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "benzhuo", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "system.combat.dodge", type: "add", value: "-5" }
    ]
    }
  },
  {
    id: "jinli",
    name: "XJZL.Status.Jinli", // 劲力
    description: "XJZL.Status.JinliDesc",
    img: "systems/xjzl-system/assets/icons/ae/劲力.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "jinli", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "system.combat.damages.skill.mod", type: "add", value: "5" }
    ]
    }
  },
  {
    id: "wuqishi",
    name: "XJZL.Status.Wuqishi", // 武器势
    description: "XJZL.Status.WuqishiDesc",
    img: "systems/xjzl-system/assets/icons/ae/武器势.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "wuqishi", stackable: true, maxStacks: 0 } },
    system: { changes: [] }
  },
  {
    id: "fali",
    name: "XJZL.Status.Fali", // 乏力
    description: "XJZL.Status.FaliDesc",
    img: "systems/xjzl-system/assets/icons/ae/乏力.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "fali", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "system.combat.damages.skill.mod", type: "add", value: "-10" }
    ]
    }
  },
  {
    id: "chanshou",
    name: "XJZL.Status.Chanshou", // 颤手
    description: "XJZL.Status.ChanshouDesc",
    img: "systems/xjzl-system/assets/icons/ae/颤手.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "chanshou", stackable: true, maxStacks: 5 } },
    system: {
      changes: []
    }
  },
  {
    id: "yishang",
    name: "XJZL.Status.Yishang", // 易伤
    description: "XJZL.Status.YishangDesc",
    img: "systems/xjzl-system/assets/icons/ae/易伤.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "yishang", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "flags.xjzl-system.bleedOnHit", type: "add", value: "10" }
    ]
    }
  },
  {
    id: "jinqi_stack",
    name: "XJZL.Status.JinqiStack", // 劲气
    description: "XJZL.Status.JinqiStackDesc",
    img: "systems/xjzl-system/assets/icons/ae/劲气.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "jinqi_stack", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "system.combat.damages.skill.mod", type: "add", value: "10" }
    ]
    }
  },

  // ====================================================
  // 3. 特殊状态类 (Named Special)
  // ====================================================
  {
    id: "unstable",
    name: "XJZL.Status.UnstableName", // 下盘不稳
    description: "XJZL.Status.UnstableDesc",
    img: "systems/xjzl-system/assets/icons/ae/下盘不稳.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "unstable", stackable: false } },
    system: {
      changes: [
      { key: "flags.xjzl-system.unstable", type: "override", value: "true" }
    ]
    }
  },
  {
    id: "riding",
    name: "XJZL.Status.Riding", // 骑乘
    description: "XJZL.Status.RidingDesc",
    img: "systems/xjzl-system/assets/icons/ae/骑乘.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "riding", stackable: false } },
    system: {
      changes: [] // 纯标记状态：不改动数值，仅供骑乘类武学/内功脚本判断
    }
  },
  {
    id: "blind",
    name: "XJZL.Status.Blind", // 目盲
    description: "XJZL.Status.BlindDesc",
    img: "systems/xjzl-system/assets/icons/ae/目盲.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "blind", stackable: false } },
    system: {
      changes: [
      { key: "flags.xjzl-system.attackLevel", type: "add", value: "-1" },
      { key: "flags.xjzl-system.feintLevel", type: "add", value: "-1" },
      { key: "flags.xjzl-system.grantAttackLevel", type: "add", value: "1" }
    ]
    }
  },
  {
    id: "beast_panic",
    name: "XJZL.Status.BeastPanic",
    description: "XJZL.Status.BeastPanicDesc",
    img: "systems/xjzl-system/assets/icons/ae/恐慌.png",
    showIcon: 2,
    flags: { "xjzl-system": { slug: "beast_panic", stackable: false } },
    system: { changes: [
      { key: "flags.xjzl-system.attackLevel", type: "add", value: "-1" },
      { key: "flags.xjzl-system.feintLevel", type: "add", value: "-1" },
      { key: "flags.xjzl-system.unstable", type: "override", value: "true" }
    ] }
  },
  {
    id: "beast_dazzled",
    name: "XJZL.Status.BeastDazzled",
    description: "XJZL.Status.BeastDazzledDesc",
    img: "systems/xjzl-system/assets/icons/ae/夺目.png",
    showIcon: 2,
    flags: { "xjzl-system": { slug: "beast_dazzled", stackable: false } },
    system: { changes: [{ key: "flags.xjzl-system.attackLevel", type: "add", value: "-1" }] }
  },
  {
    id: "beast_roar",
    name: "XJZL.Status.BeastRoar",
    description: "XJZL.Status.BeastRoarDesc",
    img: "systems/xjzl-system/assets/icons/ae/熊咆.png",
    showIcon: 2,
    flags: { "xjzl-system": { slug: "beast_roar", stackable: false } },
    system: { changes: [
      { key: "flags.xjzl-system.attackLevel", type: "add", value: "1" },
      { key: "system.combat.crit_waigong", type: "add", value: "-1" },
      { key: "system.combat.crit_neigong", type: "add", value: "-1" }
    ] }
  },
  {
    id: "beast_hunt",
    name: "XJZL.Status.BeastHunt",
    description: "XJZL.Status.BeastHuntDesc",
    img: "systems/xjzl-system/assets/icons/ae/围狩.png",
    showIcon: 2,
    flags: { "xjzl-system": {
      slug: "beast_hunt",
      stackable: false,
      scripts: [{
        label: "围狩追加流失",
        trigger: "damaged",
        active: true,
        script: `// 只拦截本状态正在追加的那笔伤害，不排除其他来源的气血流失。
const loss = Number(args.hpLost || 0) + Number(args.hutiLost || 0) + Number(args.mpLost || 0);
if (loss <= 0 || actor._xjzlBeastHuntResolving) return;

actor._xjzlBeastHuntResolving = true;
try {
  const result = await actor.applyDamage({
    amount: 5,
    type: "liushi",
    attacker: args.attacker || null,
    targetTokenUuid: args.targetTokenUuid || actor.token?.document?.uuid || null,
    move: args.move || null,
    item: args.item || null,
    isHit: true
  });

  const actualLoss = Number(result?.hpLost || 0) + Number(result?.hutiLost || 0)
    + Number(result?.mpLost || 0) + Number(result?.tiliLost || 0);
  const parts = [];
  if (Number(result?.hutiLost || 0) > 0) parts.push("护体 -" + result.hutiLost);
  if (Number(result?.hpLost || 0) > 0) parts.push("气血 -" + result.hpLost);
  if (Number(result?.mpLost || 0) > 0) parts.push("内力 -" + result.mpLost);
  if (Number(result?.tiliLost || 0) > 0) parts.push("体力 -" + result.tiliLost);
  const detail = parts.length > 0 ? parts.join("、") : "实际损失 0";
  await ChatMessage.create({
    author: game.user.id,
    speaker: ChatMessage.getSpeaker({ actor }),
    content: '<div class="xjzl-chat-card" style="padding:4px 8px;border-left:3px solid #8b0000;background:rgba(139,0,0,0.05);"><b style="color:#8b0000;">围狩触发</b><div>追加 5 点气血流失（实际结算：' + detail + '，共 ' + actualLoss + ' 点）。</div></div>',
    style: CONST.CHAT_MESSAGE_STYLES.OTHER
  });
} finally {
  delete actor._xjzlBeastHuntResolving;
}`
      }]
    } },
    system: { changes: [] }
  },
  {
    id: "beast_elephant_king",
    name: "XJZL.Status.BeastElephantKing",
    description: "XJZL.Status.BeastElephantKingDesc",
    img: "systems/xjzl-system/assets/icons/ae/象王.png",
    showIcon: 2,
    flags: { "xjzl-system": { slug: "beast_elephant_king", stackable: true, maxStacks: 3 } },
    system: { changes: [
      { key: "system.combat.speed", type: "add", value: "2" },
      { key: "flags.xjzl-system.beastHitBonus", type: "add", value: "10" }
    ] }
  },
  {
    id: "beast_crane_dance",
    name: "XJZL.Status.BeastCraneDance",
    description: "XJZL.Status.BeastCraneDanceDesc",
    img: "systems/xjzl-system/assets/icons/ae/鹤舞.png",
    showIcon: 2,
    flags: { "xjzl-system": { slug: "beast_crane_dance", stackable: false } },
    duration: { value: 1, units: "rounds", expiry: "turnStart", expired: false },
    system: { changes: [{ key: "system.combat.dodge", type: "add", value: "5" }] }
  },
  {
    id: "beast_grapple",
    name: "XJZL.Status.BeastGrapple",
    description: "XJZL.Status.BeastGrappleDesc",
    img: "systems/xjzl-system/assets/icons/ae/擒抱.png",
    showIcon: 2,
    flags: { "xjzl-system": { slug: "beast_grapple", stackable: false } },
    system: { changes: [] }
  },
  {
    id: "beast_search",
    name: "XJZL.Status.BeastSearch",
    description: "XJZL.Status.BeastSearchDesc",
    img: "systems/xjzl-system/assets/icons/ae/寻猎.png",
    showIcon: 2,
    flags: { "xjzl-system": { slug: "beast_search", stackable: false } },
    system: { changes: [
      { key: "system.skills.tancha.mod", type: "add", value: "1" },
      { key: "system.skills.zhuizong.mod", type: "add", value: "1" }
    ] }
  },
  {
    id: "beast_wayfinding",
    name: "XJZL.Status.BeastWayfinding",
    description: "XJZL.Status.BeastWayfindingDesc",
    img: "systems/xjzl-system/assets/icons/ae/识途.png",
    showIcon: 2,
    flags: { "xjzl-system": { slug: "beast_wayfinding", stackable: false } },
    system: { changes: [{ key: "system.skills.zhuizong.mod", type: "add", value: "1" }] }
  },
  {
    id: "beast_cunning",
    name: "XJZL.Status.BeastCunning",
    description: "XJZL.Status.BeastCunningDesc",
    img: "systems/xjzl-system/assets/icons/ae/狡黠.png",
    showIcon: 2,
    flags: { "xjzl-system": { slug: "beast_cunning", stackable: false } },
    system: { changes: [{ key: "system.skills.qianxing.mod", type: "add", value: "2" }] }
  },
  {
    id: "beast_benefactor",
    name: "XJZL.Status.BeastBenefactor",
    description: "XJZL.Status.BeastBenefactorDesc",
    img: "systems/xjzl-system/assets/icons/ae/贵人.png",
    showIcon: 2,
    flags: { "xjzl-system": { slug: "beast_benefactor", stackable: false } },
    system: { changes: [
      { key: "system.skills.shuofu.mod", type: "add", value: "1" },
      { key: "system.skills.jiaoyi.mod", type: "add", value: "1" }
    ] }
  },
  {
    id: "beast_fortune",
    name: "XJZL.Status.BeastFortune",
    description: "XJZL.Status.BeastFortuneDesc",
    img: "systems/xjzl-system/assets/icons/ae/富贵.png",
    showIcon: 2,
    flags: { "xjzl-system": { slug: "beast_fortune", stackable: false } },
    system: { changes: [
      { key: "system.skills.shuofu.mod", type: "add", value: "2" },
      { key: "system.skills.jiaoyi.mod", type: "add", value: "2" }
    ] }
  },
  {
    id: "beast_horse_spirit",
    name: "XJZL.Status.BeastHorseSpirit",
    description: "XJZL.Status.BeastHorseSpiritDesc",
    img: "systems/xjzl-system/assets/icons/ae/神驹.png",
    showIcon: 2,
    flags: { "xjzl-system": { slug: "beast_horse_spirit", stackable: false } },
    system: { changes: [{ key: "system.combat.initiative", type: "add", value: "5" }] }
  },
  {
    id: "deaf",
    name: "XJZL.Status.Deaf", // 耳鸣
    description: "XJZL.Status.DeafDesc",
    img: "systems/xjzl-system/assets/icons/ae/耳鸣.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "deaf", stackable: false } },
    system: {
      changes: [
      { key: "flags.xjzl-system.grantAttackLevel", type: "add", value: "1" }
    ]
    }
  },
  {
    id: "root",
    name: "XJZL.Status.Root", // 禁足
    description: "XJZL.Status.RootDesc",
    img: "systems/xjzl-system/assets/icons/ae/禁足.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "root", stackable: false } },
    system: {
      changes: [
      { key: "flags.xjzl-system.forceSpeedZero", type: "override", value: "true" },
      { key: "flags.xjzl-system.forceDodgeZero", type: "override", value: "true" }
    ]
    }
  },
  {
    id: "cuogu",
    name: "XJZL.Status.Cuogu", // 错骨
    description: "XJZL.Status.CuoguDesc",
    img: "systems/xjzl-system/assets/icons/ae/错骨.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "cuogu", stackable: false } },
    system: {
      changes: [
      { key: "flags.xjzl-system.attackLevel", type: "add", value: "-1" },
      { key: "system.combat.kanpo", type: "add", value: "-5" },
      { key: "system.combat.resistances.skill.mod", type: "add", value: "-10" }
    ]
    }
  },
  {
    id: "fushen",
    name: "XJZL.Status.Fushen", // 缚身
    description: "XJZL.Status.FushenDesc",
    img: "systems/xjzl-system/assets/icons/ae/缚身.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "fushen", stackable: false } },
    system: {
      changes: []
    }
  },
  {
    id: "chizhi",
    name: "XJZL.Status.Chizhi", // 迟滞
    description: "XJZL.Status.ChizhiDesc",
    img: "systems/xjzl-system/assets/icons/ae/迟滞.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "chizhi", stackable: false } },
    system: {
      changes: []
    }
  },
  {
    id: "fengzhao",
    name: "XJZL.Status.Fengzhao", // 封招
    description: "XJZL.Status.FengzhaoDesc",
    img: "systems/xjzl-system/assets/icons/ae/封招.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "fengzhao", stackable: false } },
    system: {
      changes: []
    }
  },
  {
    id: "stun", // 定身
    name: "XJZL.Status.Stun",
    description: "XJZL.Status.StunDesc",
    img: "systems/xjzl-system/assets/icons/ae/定身（无法行动）.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "stun", stackable: false } },
    system: {
      changes: [
      { key: "flags.xjzl-system.forceSpeedZero", type: "override", value: "true" },
      { key: "flags.xjzl-system.forceDodgeZero", type: "override", value: "true" },
      { key: "flags.xjzl-system.stun", type: "override", value: "true" },
      { key: "flags.xjzl-system.blockStance", type: "override", value: "true" }
    ]
    }
  },
  {
    id: "dianxue",
    name: "XJZL.Status.Dianxue", // 点穴
    description: "XJZL.Status.DianxueDesc",
    img: "systems/xjzl-system/assets/icons/ae/点穴.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "dianxue", stackable: false } },
    system: {
      changes: [
      { key: "flags.xjzl-system.forceSpeedZero", type: "override", value: "true" },
      { key: "flags.xjzl-system.forceDodgeZero", type: "override", value: "true" },
      { key: "flags.xjzl-system.stun", type: "override", value: "true" }
    ]
    }
  },
  {
    id: "xuanyun",
    name: "XJZL.Status.Xuanyun", // 眩晕
    description: "XJZL.Status.XuanyunDesc",
    img: "systems/xjzl-system/assets/icons/ae/眩晕.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "xuanyun", stackable: false } },
    system: {
      changes: [
      { key: "flags.xjzl-system.stun", type: "override", value: "true" }
    ]
    }
  },
  {
    id: "rage",
    name: "XJZL.Status.Rage", // 走火入魔
    description: "XJZL.Status.RageDesc",
    img: "systems/xjzl-system/assets/icons/ae/走火入魔.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "rage", stackable: false } },
    system: {
      changes: []
    }
  },
  {
    id: "zibi",
    name: "XJZL.Status.Zibi", // 自闭
    description: "XJZL.Status.ZibiDesc",
    img: "systems/xjzl-system/assets/icons/ae/自闭.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: {
      "xjzl-system": {
        slug: "zibi",
        stackable: false,
        // 被击必暴 + 命中后解除：preDefense（命中后、暴击倍率计算前，防御者侧）由脚本引擎执行
        scripts: [
          {
            label: "自闭：被击必暴并解除",
            trigger: "preDefense",
            active: true,
            script: [
              "// 自闭：失去五感，被击必暴。仅对带招式/物品来源的真实攻击生效，",
              "// 流血等 dot 与通用伤害工具（不传 move/item）不会误触发或消耗自闭。",
              "if (!args.move && !args.item) return;",
              "// 野兽攻击永不暴击：不得覆盖攻击侧 neverCrit 抑制，只解除自闭。",
              "if (args.attacker?.type !== \"creature\") {",
              "  args.config.isCrit = true;",
              "  args.config.applyCritDamage = true;",
              "}",
              "// 命中即解除自闭（含野兽攻击）；removeEffect 内部处理权限代理、飘字与聊天卡。",
              "await game.xjzl.api.effects.removeEffect(actor, \"zibi\", 1);"
            ].join("\n")
          }
        ]
      }
    },
    system: {
      changes: []
    }
  },
  {
    id: "prone",
    name: "XJZL.Status.Prone", // 倒地
    description: "XJZL.Status.ProneDesc",
    img: "systems/xjzl-system/assets/icons/ae/倒地.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "prone", stackable: false } },
    system: {
      changes: [
      { key: "flags.xjzl-system.grantAttackLevel", type: "add", value: "1" },
      { key: "flags.xjzl-system.defendFeintLevel", type: "add", value: "1" }
    ]
    }
  },
  {
    id: "fatigue",
    name: "XJZL.Status.Fatigue", // 疲劳
    description: "XJZL.Status.FatigueDesc",
    img: "systems/xjzl-system/assets/icons/ae/疲劳.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "fatigue", stackable: false } },
    system: {
      changes: [
      { key: "flags.xjzl-system.attackLevel", type: "add", value: "-1" },
      { key: "flags.xjzl-system.feintLevel", type: "add", value: "-1" }
    ]
    }
  },
  {
    id: "hunger",
    name: "XJZL.Status.Hunger", // 饥饿
    description: "XJZL.Status.HungerDesc",
    img: "systems/xjzl-system/assets/icons/ae/饥饿.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "hunger", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "system.attributes.tipo.mod", type: "add", value: "-1" }
    ]
    }
  },
  {
    id: "bleed_stack", // 流血
    name: "XJZL.Status.BleedStack", // 流血
    description: "XJZL.Status.BleedStackDesc",
    img: "systems/xjzl-system/assets/icons/ae/流血.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "bleed_stack", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      // 每层回合初造成 10 点流血伤害 (正数，因为我们在代码里是作为伤害量处理)
      { key: "flags.xjzl-system.takeBleedDamageTurnStart", type: "add", value: "10" }
    ]
    }
  },
  {
    id: "endless_bleed", // 血流不止
    name: "XJZL.Status.EndlessBleed", // 血流不止
    description: "XJZL.Status.EndlessBleedDesc",
    img: "systems/xjzl-system/assets/icons/ae/血流不止.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "endless_bleed", stackable: false } },
    system: {
      changes: [
    ]
    }
  },
  {
    id: "pain",
    name: "XJZL.Status.Pain", // 剧痛
    description: "XJZL.Status.PainDesc",
    img: "systems/xjzl-system/assets/icons/ae/剧痛.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "pain", stackable: false } },
    system: {
      changes: [
      { key: "flags.xjzl-system.unstable", type: "override", value: "true" }, // 速度减半(复用下盘不稳Flag)
      { key: "flags.xjzl-system.attackLevel", type: "add", value: "-1" },
      { key: "flags.xjzl-system.feintLevel", type: "add", value: "-1" }
    ]
    }
  },
  {
    id: "bloodloss",
    name: "XJZL.Status.BloodLoss", // 失血
    description: "XJZL.Status.BloodLossDesc",
    img: "systems/xjzl-system/assets/icons/ae/失血.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "bloodloss", stackable: true, maxStacks: 0 } },
    system: {
      changes: [
      { key: "flags.xjzl-system.bloodLossLevel", type: "add", value: "1" }
    ]
    }
  },
  {
    id: "unconscious",
    name: "XJZL.Status.Unconscious", // 昏迷
    description: "XJZL.Status.UnconsciousDesc",
    img: "systems/xjzl-system/assets/icons/ae/昏迷.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "unconscious", stackable: false } },
    system: {
      changes: [
      { key: "flags.xjzl-system.stun", type: "override", value: "true" },
    ]
    }
  },
  {
    id: "pofang",
    name: "XJZL.Status.Pofang", // 破防
    description: "XJZL.Status.PofangDesc",
    img: "systems/xjzl-system/assets/icons/ae/破防.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "pofang", stackable: false } },
    duration: { value: 1, units: "rounds", expiry: "turnStart", expired: false }, //破防就是持续1回合（V14 结构）
    system: {
      changes: [
      { key: "flags.xjzl-system.blockStance", type: "override", value: "true" }
    ]
    }
  },
  {
    id: "zuidao",
    name: "XJZL.Status.Zuidao", // 醉倒
    description: "XJZL.Status.ZuidaoDesc",
    img: "systems/xjzl-system/assets/icons/ae/醉倒.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "zuidao", stackable: false } },
    system: {
      changes: [
      // 移动速度减半：复用系统中的 unstable 逻辑（或直接修改速度倍率）
      { key: "flags.xjzl-system.unstable", type: "override", value: "true" },
      { key: "flags.xjzl-system.attackLevel", type: "add", value: "-1" },
    ]
    }
  },
  {
    id: "dying",
    name: "XJZL.Status.Dying",  //濒死
    description: "XJZL.Status.DyingDesc",
    img: "systems/xjzl-system/assets/icons/ae/濒死.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "dying", stackable: false } },
    system: {
      changes: [
      // { key: "flags.xjzl-system.stun", type: "override", value: "true" }
      { key: "flags.xjzl-system.regenMpTurnStart", type: "add", value: "-5" }
    ]
    }
  },
  {
    id: "dead",
    name: "XJZL.Status.Dead", // 死亡
    description: "XJZL.Status.DeadDesc",
    img: "systems/xjzl-system/assets/icons/ae/死亡.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "dead", stackable: false } },
    // changes: [
    //   { key: "flags.xjzl-system.stun", type: "override", value: "true" }
    // ]
  },
  {
    id: "wutong",
    name: "XJZL.Status.Wutong", // 无痛
    description: "XJZL.Status.WutongDesc",
    img: "systems/xjzl-system/assets/icons/ae/无痛.png",
    showIcon: 2, // V14 默认 CONDITIONAL 只显示临时特效图标，通用状态须常显
    flags: { "xjzl-system": { slug: "wutong", stackable: false } },
    system: {
      changes: [
      { key: "flags.xjzl-system.noRageOnHit", type: "override", value: "true" }
    ]
    }
  }
];

// 规则表只声明本期已审计的系统状态；其他系统状态仍保持未分类，避免由“系统状态”身份推断免疫范围。
const SYSTEM_STATUS_RULES = {
  sielie: ["basic", "duration", 1], pojia: ["basic", "duration", 1],
  bunu: ["basic", "duration", 2], jinxu: ["basic", "duration", 2], jinshi: ["basic", "duration", 2],
  jinfan: ["basic", "duration", 2], jinqi: ["basic", "duration", 2], jinjue: ["basic", "duration", 2],
  jinliao: ["basic", "duration", 2], qizhi: ["basic", "duration", 2], poyi: ["basic", "duration", 2],
  tuoli: ["basic", "duration", 2], lianji: ["basic", "duration", 2], cuoluan: ["basic", "duration", 2],
  jiaoxie: ["basic", "duration", 3],
  yangxue: ["basic", "stack", 1], juqi: ["basic", "stack", 1], qixu: ["basic", "stack", 1],
  chengfeng: ["basic", "stack", 1], gangjin: ["basic", "stack", 1], mianjin: ["basic", "stack", 1],
  panshi: ["basic", "stack", 1], hushen: ["basic", "stack", 1], xujin: ["basic", "stack", 1],
  youyu: ["basic", "stack", 1], yanzhan: ["basic", "stack", 1], yudun: ["basic", "stack", 1],
  shizhun: ["basic", "stack", 1], yanli: ["basic", "stack", 1], qingling: ["basic", "stack", 1],
  benzhuo: ["basic", "stack", 1], jinli: ["basic", "stack", 2], wuqishi: ["basic", "stack", 2],
  fali: ["basic", "stack", 2], chanshou: ["basic", "stack", 2], yishang: ["basic", "stack", 3],
  jinqi_stack: ["basic", "stack", 3],
  unstable: ["powerful", null, 1], blind: ["powerful", null, 1], deaf: ["powerful", null, 1],
  root: ["powerful", null, 1], cuogu: ["powerful", null, 1], fushen: ["powerful", null, 1],
  chizhi: ["powerful", null, 2], fengzhao: ["powerful", null, 2], stun: ["powerful", null, 3],
  dianxue: ["powerful", null, 3], xuanyun: ["powerful", null, 3], rage: ["powerful", null, 3],
  zibi: ["powerful", null, 3], unconscious: ["special", null, 2], prone: ["special", null, null],
  fatigue: ["special", null, null], hunger: ["special", null, null], bleed_stack: ["special", null, null],
  pain: ["special", null, null], bloodloss: ["special", null, null]
};
for (const effect of XJZL.statusEffects) {
  const [statusCategory, statusSubtype, tier] = SYSTEM_STATUS_RULES[effect.id] ?? [];
  if (!statusCategory) continue;
  Object.assign(effect.flags["xjzl-system"], { statusCategory });
  if ([1, 2, 3].includes(tier)) effect.flags["xjzl-system"].tier = tier;
  if (statusSubtype) effect.flags["xjzl-system"].statusSubtype = statusSubtype;
}

// 战局功能的枚举配置是 Sheet、运行面板与聊天卡的共同单一事实源。
XJZL.encounter = {
  fieldTriggers: {
    combatStart: "XJZL.Encounter.Triggers.CombatStart",
    roundStart: "XJZL.Encounter.Triggers.RoundStart",
    roundEnd: "XJZL.Encounter.Triggers.RoundEnd",
    specificRoundStart: "XJZL.Encounter.Triggers.SpecificRoundStart",
    intervalRoundStart: "XJZL.Encounter.Triggers.IntervalRoundStart",
    combatantTurnStart: "XJZL.Encounter.Triggers.CombatantTurnStart",
    combatantTurnEnd: "XJZL.Encounter.Triggers.CombatantTurnEnd"
  },
  fieldTargets: {
    friendly: "XJZL.Encounter.TargetModes.Friendly",
    hostile: "XJZL.Encounter.TargetModes.Hostile",
    custom: "XJZL.Encounter.TargetModes.Custom"
  },
  actionTargets: {
    selected: "XJZL.Encounter.TargetModes.Selected",
    friendlyAll: "XJZL.Encounter.TargetModes.FriendlyAll",
    hostileAll: "XJZL.Encounter.TargetModes.HostileAll",
    none: "XJZL.Encounter.TargetModes.None"
  },
  automationTypes: {
    damage: "XJZL.Encounter.AutomationTypes.Damage",
    healing: "XJZL.Encounter.AutomationTypes.Healing",
    rage: "XJZL.Encounter.AutomationTypes.Rage",
    description: "XJZL.Encounter.AutomationTypes.Description"
  },
  supportPermissions: {
    gm: "XJZL.Encounter.PermissionGm",
    players: "XJZL.Encounter.PermissionPlayers"
  }
};

//暂停用侠界笑话
XJZL.pauseFlavorText = [
  "全荒山寨的杀孽加起来没有过来的神风帮弟子一个人多，而神风弟子是十八正道",
  "即使是天下第一，打狗也要三巴掌",
  "侠界人早起第一件事就是开启架招",
  "正气爷打架最常做的事是什么？ 答：把书收起来再掏出来",
  "将军营在马上的战斗力非常强,但战斗时他的马往往都不在身边",
  "姑苏行用吹箫让人禁足和剧痛，所以是“箫禁疼”"
];
