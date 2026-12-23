import { makeCountersField } from "./counters-schema.mjs";

/**
 * 玩家角色 (PC) 数据模型
 * ==========================================
 * 系统: xjzl-system
 * 
 * 核心职责:
 * 1. defineSchema —— 定义持久化到数据库的字段（只存"事实"数据）
 * 2. prepareBaseData —— 挂载 Schema 之外的运行时字段，作为 AE 的写入落点
 * 3. prepareDerivedData —— 计算武侠规则的衍生数据（total 等面板值）
 * ==========================================
 */
export class XJZLCharacterData extends foundry.abstract.TypeDataModel {

  /**
   * ------------------------------------------------------------
   * 1. 数据库结构定义 (Schema)
   * ------------------------------------------------------------
   * 定义存储在 actors.db 中的字段。
   * 使用 foundry.data.fields 保证类型安全。
   *
   * 设计原则：Schema 只持久化"事实"数据 —— 玩家手动维护或必须存档的
   * 状态（基础值 value、已分配点数 assigned、资源 value/max 等）。
   * 凡是能算出来的派生值（mod, total, bonus 及整个 combat 面板）一律不入库，
   * 改由 prepareBaseData 在每次数据准备时以内存属性重建。
   * 注意：这些派生字段在运行时依然存在、依然可被 AE 修改，只是不写入数据库。
   * 好处：存档体积小；修改计算公式无需数据迁移；派生字段每次从 0 重建，
   * 从结构上杜绝加成重复叠加。
   */
  static defineSchema() {
    const fields = foundry.data.fields;

    // [Helper] 七维属性模板：仅持久化 基础值(value) 和 已分配点数(assigned)，
    // mod/total 等派生字段由 prepareBaseData 挂载
    const makeStatField = (labelKey) => new fields.SchemaField({
      value: new fields.NumberField({ required: true, integer: true, initial: 1, label: "XJZL.Stats.Base" }),
      assigned: new fields.NumberField({ required: true, integer: true, initial: 0, label: "XJZL.Stats.Assigned" })
    }, { label: labelKey });

    // [Helper] 资源池模板：仅持久化 当前值(value) 和 最大值(max)，
    // 上限修正 bonus 由 prepareBaseData 挂载
    const makeResourceField = (initialVal, maxVal, labelKey) => new fields.SchemaField({
      value: new fields.NumberField({ required: true, integer: true, initial: initialVal, label: labelKey }),
      max: new fields.NumberField({ required: true, integer: true, initial: maxVal })
    });

    // [Helper] 技艺模板：仅持久化基础等级，其余字段
    // (mod, bookBonus, total, checkMod, bookCheck) 由 prepareBaseData 挂载
    const makeArtSchema = () => new fields.SchemaField({
      value: new fields.NumberField({ initial: 0, min: 0, integer: true }) // 基础等级 (手动)
    });

    // 使用循环构建对象结构
    const artsSchema = {};
    for (const artKey of Object.keys(CONFIG.XJZL.arts)) {
      artsSchema[artKey] = makeArtSchema();
    }

    // 动态构建经脉尝试次数 Schema，复用 Config 定义
    const attemptsSchema = {};
    for (const key of Object.keys(CONFIG.XJZL.acupoints)) {
      attemptsSchema[key] = new fields.NumberField({ initial: 0, min: 0, integer: true });
    }

    // combat 面板全部为派生数据，Schema 中不定义字段，
    // 由 prepareBaseData 构建为纯内存对象

    return {
      // === A. 基础档案 (Info) ===
      // 记录角色的身份、外貌等 Roleplay 信息
      info: new fields.SchemaField({
        gender: new fields.StringField({ initial: "", label: "XJZL.Info.Gender" }),   // 性别
        zi: new fields.StringField({ initial: "", label: "XJZL.Info.Zi" }),           // 字
        title: new fields.StringField({ initial: "", label: "XJZL.Info.Title" }),     // 称号

        age: new fields.NumberField({ min: 0, initial: 18, integer: true, label: "XJZL.Info.Age" }), // 年龄
        height: new fields.StringField({ initial: "", label: "XJZL.Info.Height" }),   // 身高 
        weight: new fields.StringField({ initial: "", label: "XJZL.Info.Weight" }),   // 体重

        sect: new fields.StringField({ initial: "", label: "XJZL.Info.Sect" }),       // 门派 (ID或Key)
        background: new fields.StringField({ initial: "", label: "XJZL.Info.Background" }), // 身世背景
        personality: new fields.StringField({ initial: "", label: "XJZL.Info.Personality" }), // 性格特质

        bio: new fields.HTMLField({ label: "XJZL.Info.Bio" }),                        // 详细传记 (富文本)
        appearance: new fields.StringField({ label: "XJZL.Info.Appearance" })         // 外貌简述
      }),

      // === B. 七维属性 (Stats) ===
      // 核心骨架，全拼音命名。初始为1，变为负数触发死亡逻辑。
      stats: new fields.SchemaField({
        // 自由属性点 (可自由分配到除悟性外的属性上)
        freePoints: new fields.SchemaField({
          value: new fields.NumberField({ min: 0, initial: 0, integer: true }), // 初始赠送
          // mod/total 由 prepareBaseData 挂载
        }, { label: "XJZL.Stats.FreePoints" }),

        // 悟性特殊处理：包含玄关打通状态
        wuxing: new fields.SchemaField({
          value: new fields.NumberField({ required: true, integer: true, initial: 1, label: "XJZL.Stats.Base" }),
          breakLimit: new fields.NumberField({ required: true, integer: true, initial: 0, label: "XJZL.Stats.WuxingBreakLimit" })
          // mod 由 prepareBaseData 挂载
        }, { label: "XJZL.Stats.Wuxing" }),

        liliang: makeStatField("XJZL.Stats.Liliang"), // 力量
        shenfa: makeStatField("XJZL.Stats.Shenfa"),   // 身法
        neixi: makeStatField("XJZL.Stats.Neixi"),     // 内息
        tipo: makeStatField("XJZL.Stats.Tipo"),       // 体魄
        qigan: makeStatField("XJZL.Stats.Qigan"),     // 气感
        shencai: makeStatField("XJZL.Stats.Shencai")  // 神采
      }),

      // === C. 修为池 (Cultivation) ===
      // 仅存储“存量”数据 (当前余额)。
      // 这里的数值 = 总获得量 - 已投入到内功/武学中的量
      cultivation: new fields.SchemaField({
        general: new fields.NumberField({ min: 0, initial: 0, label: "XJZL.Cultivation.General" }), // 通用修为剩余
        neigong: new fields.NumberField({ min: 0, initial: 0, label: "XJZL.Cultivation.Neigong" }), // 专属内功修为剩余
        wuxue: new fields.NumberField({ min: 0, initial: 0, label: "XJZL.Cultivation.Wuxue" }),     // 专属武学修为剩余
        arts: new fields.NumberField({ min: 0, initial: 0, label: "XJZL.Cultivation.Arts" }),       // 专属技艺修为剩余
      }),

      // === D. 核心资源 (Resources) ===
      // 战斗中高频变动的数据
      resources: new fields.SchemaField({
        hp: makeResourceField(10, 10, "XJZL.Resources.HP"),    // 气血 (Health)
        mp: makeResourceField(0, 0, "XJZL.Resources.MP"),      // 内力 (Mana/Qi)
        rage: makeResourceField(0, 10, "XJZL.Resources.Rage"), // 怒气 (Rage) - 初始0, 上限10
        // 休息资源 (小憩次数)
        // value: 当前剩余次数, max: 每日最大次数 (默认2)
        rest: new fields.SchemaField({
          value: new fields.NumberField({ required: true, integer: true, initial: 2, min: 0, label: "XJZL.Resources.RestValue" }),
          max: new fields.NumberField({ required: true, integer: true, initial: 2, min: 0, label: "XJZL.Resources.RestMax" })
        }),

        // 银两：只存余额。
        // 交易记录存储在 history 中，通过 type="item" 或 "resource" 区分
        silver: new fields.NumberField({ min: 0, initial: 0, label: "XJZL.Resources.Silver" }),

        satiety: makeResourceField(100, 100, "XJZL.Resources.Satiety"),// 饱食度 (Satiety): 上限100
        alcohol: makeResourceField(0, 0, "XJZL.Resources.Alcohol"),//酒量 (Alcohol): 当前值可超上限,上限在 prepareDerivedData 中计算 (等于体魄)，这里初始设为0
        morale: makeResourceField(0, 100, "XJZL.Resources.Morale"),// 士气 (Morale): 0-100
        // 杀戮 (Shalu): 0-100
        // 注意：达到100转杀孽的逻辑需要在 Actor._onUpdate 或 Item 逻辑中处理，这里只管存
        shalu: makeResourceField(0, 100, "XJZL.Resources.Shalu"),
        // 杀孽 (Shanie): 无上限整数
        shanie: new fields.NumberField({ min: 0, initial: 0, integer: true, label: "XJZL.Resources.Shanie" }),
        // 护体真气 (Huti): 无限叠加，优先扣除
        // 只需要存当前值，不需要 max
        huti: new fields.NumberField({ min: 0, initial: 0, integer: true, label: "XJZL.Resources.Huti" })
      }),

      // === E. 战斗属性 (Combat) ===
      // 全部为运行时派生数据：格挡/速度/攻防等简单数值，以及武器等级、
      // 伤害、抗性、消耗 (weaponRanks/damages/resistances/costs) 均由
      // prepareBaseData 构建为内存对象。保留空容器是为了让
      // system.combat.xxx 路径始终可访问（AE 依赖路径落点）。
      combat: new fields.SchemaField({
        // 字段在 prepareBaseData 中构建
      }),

      // === F. 武学状态 (Martial Status) ===
      martial: new fields.SchemaField({
        active_neigong: new fields.StringField({ label: "XJZL.Resources.ActiveNeigong" }), // 当前运行内功的 UUID

        // 当前架招 (Stance)
        stance: new fields.StringField({ label: "XJZL.Martial.Stance" }),     // 存 Move ID (具体哪一招)
        stanceItemId: new fields.StringField({ label: "XJZL.Martial.StanceItemId" }), // 存 Item ID (所属武学)
        stanceActive: new fields.BooleanField({ initial: false }),                    // 架招是否激活
      }),

      // === G. 社交与声望 (Social) ===
      social: new fields.SchemaField({
        // 势力声望
        rep_chaoting: new fields.NumberField({ initial: 0, integer: true, label: "XJZL.Social.RepChaoting" }), // 朝廷
        rep_wulin: new fields.NumberField({ initial: 0, integer: true, label: "XJZL.Social.RepWulin" }),       // 武林

        // 道德指数
        xiayi: new fields.NumberField({ initial: 0, min: 0, integer: true, label: "XJZL.Social.Xiayi" }), // 侠义
        exing: new fields.NumberField({ initial: 0, min: 0, integer: true, label: "XJZL.Social.Exing" }), // 恶行

        // 处世态度 (重视/无视)
        attitude_chaoting: new fields.StringField({ initial: "none", label: "XJZL.Social.AttitudeChaoting" }),
        attitude_wulin: new fields.StringField({ initial: "none", label: "XJZL.Social.AttitudeWulin" }),
        attitude_shisu: new fields.StringField({ initial: "none", label: "XJZL.Social.AttitudeShisu" }),

        // 嗜好 (最多3个)
        shihao: new fields.ArrayField(new fields.StringField(), {
          max: 3,
          label: "XJZL.Info.Hobbies",
          initial: ["", "", ""] // 初始化填充3个空位，避免后面出错
        }),

        // 关系网 (NPC好感度)
        relations: new fields.ArrayField(new fields.SchemaField({
          id: new fields.StringField(),   // 目标 Actor UUID
          name: new fields.StringField(), // 名字快照
          type: new fields.StringField(), // 关系类型 (friend/enemy)
          value: new fields.NumberField({ initial: 0 }) // 数值
        }), { label: "XJZL.Social.Relations" })
      }),

      // === 经脉系统 (jingmai) ===
      jingmai: new fields.SchemaField({
        // 0. 十二正经突破记录
        attempts: new fields.SchemaField(attemptsSchema),

        // 1. 十二正经 (Standard 12)
        standard: new fields.SchemaField({
          // 第一关
          hand_shaoyin: new fields.BooleanField(),  // 手少阴心经（少冲）
          foot_shaoyin: new fields.BooleanField(),  // 足少阴肾经（涌泉）
          hand_shaoyang: new fields.BooleanField(), // 手少阳三焦经（关冲）
          foot_shaoyang: new fields.BooleanField(), // 足少阳胆经（足窍）
          // 第二关
          hand_jueyin: new fields.BooleanField(),   // 手厥阴心包经（中冲）
          foot_jueyin: new fields.BooleanField(),   // 足厥阴肝经（大敦）
          hand_yangming: new fields.BooleanField(), // 手阳明大肠经（商阳）
          foot_yangming: new fields.BooleanField(), // 足阳明胃经（厉兑）
          // 第三关
          hand_taiyin: new fields.BooleanField(),   // 手太阴肺经（少商）
          foot_taiyin: new fields.BooleanField(),   // 足太阴脾经（隐白）
          hand_taiyang: new fields.BooleanField(),  // 手太阳小肠经（少泽）
          foot_taiyang: new fields.BooleanField()   // 足太阳膀胱经（足通）
        }),

        // 2. 奇经八脉 (Extra 8)
        extra: new fields.SchemaField({
          du: new fields.BooleanField(),      // 督脉
          ren: new fields.BooleanField(),     // 任脉
          chong: new fields.BooleanField(),   // 冲脉
          dai: new fields.BooleanField(),     // 带脉
          yangwei: new fields.BooleanField(), // 阳维脉
          yinwei: new fields.BooleanField(),  // 阴维脉
          yangqiao: new fields.BooleanField(),// 阳跷脉
          yinqiao: new fields.BooleanField()  // 阴跷脉
        }),

        // 3. 生死玄关与突破记录
        xuanguan: new fields.SchemaField({
          // 是否打通生死玄关 (影响悟性上限、属性奖励)
          broken: new fields.BooleanField({ initial: false }),
          // 突破时选择加强的武学 UUID
          buffedItem: new fields.StringField()
        })
      }),

      // 手动修正组列表
      customModifiers: new fields.ArrayField(new fields.SchemaField({
        // ID: 用于稳定索引和未来扩展
        id: new fields.StringField({ required: true, initial: () => foundry.utils.randomID() }),

        // 来源名称 (如 "剧情Buff", "重伤")
        name: new fields.StringField({ required: true, initial: "新修正组", label: "XJZL.Modifier.Name" }),

        // 启用开关
        enabled: new fields.BooleanField({ initial: true, label: "XJZL.Modifier.Enabled" }),

        // 具体的修正条目列表
        changes: new fields.ArrayField(new fields.SchemaField({
          // 目标属性路径 (如 "stats.liliang.mod", "combat.speed")
          key: new fields.StringField({ required: true, label: "XJZL.Modifier.Key" }),
          // 修正数值 (支持正负数)
          value: new fields.NumberField({ required: true, initial: 0, label: "XJZL.Modifier.Value" })
        }))
      }), { label: "XJZL.Modifier.Label" }),

      // === 技艺系统 (Arts) ===
      // 直接将构建好的对象传给 SchemaField
      arts: new fields.SchemaField(artsSchema, { label: "XJZL.Arts.Label" }),

      // === 生平经历 (History / Audit Log) ===
      // 记录角色的所有关键变动。
      // 设计目标：支持 DM 查账 (审计模式) 和 玩家查看故事 (生平模式)
      history: new fields.ArrayField(new fields.SchemaField({
        // 1. 唯一标识符 (ID)
        // 用于技术上的索引，比如未来可能需要“删除某条错误日志”
        id: new fields.StringField({ required: true, initial: () => foundry.utils.randomID() }),

        // 2. 双重时间系统
        // realTime: 现实时间戳 (毫秒)。必填，用于默认的时间倒序排列。
        realTime: new fields.NumberField({ required: true, initial: Date.now, label: "XJZL.History.RealTime" }),
        // gameDate: 游戏内时间 (字符串)。选填，DM 或系统逻辑可以留空。
        gameDate: new fields.StringField({ initial: "", label: "XJZL.History.GameDate" }),

        // 3. 分类与筛选 (Filter Tags)
        // 这里的 choices 是存入数据库的值，前端显示时请使用 localize("XJZL.History.Type." + type)
        type: new fields.StringField({
          required: true,
          choices: ["resource", "item", "social", "text"],
          initial: "text",
          label: "XJZL.History.Type.Label"
        }),

        // importance: 重要性分级 (用于前端“防乱”过滤)
        // 0 = 琐事 (如: 买消耗品, 卖杂物, 小额修为变动) -> 默认隐藏，审计模式可见
        // 1 = 正常 (如: 获得新武学, 突破境界, 大额交易) -> 默认显示
        // 2 = 关键 (如: 结识关键NPC, DM手动发放奖励, 获得神兵) -> 高亮显示
        importance: new fields.NumberField({
          initial: 1,
          choices: [0, 1, 2],
          integer: true,
          label: "XJZL.History.Importance.Label"
        }),

        // 4. 内容描述
        // title: 标题
        title: new fields.StringField({ required: true, label: "XJZL.History.Title" }),
        // delta: 变动量字符串 (如 "+1", "-500", "+20")
        delta: new fields.StringField({ initial: "", label: "XJZL.History.Delta" }),
        // balance: (快照) 变动后的余额，仅对资源类有效，方便查账
        balance: new fields.StringField({ initial: "", label: "XJZL.History.Balance" }),
        // reason: 原因/备注 (如 "商店购买", "副本掉落", "闭关修炼")
        reason: new fields.StringField({ initial: "", label: "XJZL.History.Reason" }),

        // 5. 关联引用 (Reference)
        // 存储 Item UUID 或 Actor UUID。
        // 点击日志时，可以尝试获取该对象并显示详情 (如果对象还在身上的话)
        refId: new fields.StringField({ initial: "" })
      })),

      // === 角色计数器 (Counters) ===
      // 自动化与自定义计数器的唯一持久化存储（排除 container）
      counters: makeCountersField()
    };
  }

  /**
   * ------------------------------------------------------------
   * 2. 基础数据准备 (prepareBaseData)
   * ------------------------------------------------------------
   * 在 AE 应用之前运行，挂载所有"不在 Schema 中、但需要被 AE 修改"的字段。
   *
   * Foundry 的数据准备流水线：
   * Step 1: prepareBaseData()    —— 初始化数据结构
   * Step 2: applyActiveEffects() —— 装备/Buff 通过 AE 按路径写入修正
   * Step 3: prepareDerivedData() —— 基于修正后的数据计算最终值
   *
   * AE 依赖路径落点（如 system.stats.liliang.mod、system.combat.speed），
   * 而这些路径不在 Schema 中，必须在这里先行创建 AE 才能写入，
   * prepareDerivedData 再用它们计算 total。
   * 每次数据准备都从这里从 0 重建，因此无需手动归零，也不会重复叠加。
   */
  prepareBaseData() {
    // === 0. 挂载 Stats 的运行时字段 (mod, total, neigongBonus) ===
    for (const [key, stat] of Object.entries(this.stats)) {
      if (key === 'freePoints') {
        // 自由点数比较特殊，没有 neigongBonus
        stat.mod = 0;
        stat.total = 0;
        continue;
      }

      // 常规六维 + 悟性
      stat.mod = 0;           // AE 修正接口
      stat.total = 0;         // 最终值
      stat.neigongBonus = 0;  // 内功静态加成
      stat.checkMod = 0;      // 检定修正
      stat.identityBonus = 0; // 身份加成 (技艺系统)
    }

    // === 1. 挂载 Resources 的运行时字段 (bonus) ===
    // 所有资源池的上限都可能被 AE 修正，统一提供 bonus 字段
    const resourceKeys = ["hp", "mp", "satiety", "alcohol", "morale", "shalu"];
    for (const resKey of resourceKeys) {
      if (this.resources[resKey]) {
        this.resources[resKey].bonus = 0;
      }
    }
    // 怒气上限固定为 10，仍保留 bonus 字段以保持结构一致
    if (this.resources.rage) this.resources.rage.bonus = 0;


    // === 2. 初始化技能对象 (Skills) ===
    // 这样 Active Effect 就可以指向 "system.skills.qinggong.mod" 并修改它
    this.skills = {};

    // 完整的技能列表
    const skillList = [
      "jiaoli", "zhengtuo", "paozhi", "qinbao",    // 力量系
      "qianxing", "qiaoshou", "qinggong", "mashu", // 身法系
      "renxing", "biqi", "rennai", "ningxue",      // 体魄系
      "liaoshang", "chongxue", "lianxi", "duqi",   // 内息系
      "dianxue", "zhuizong", "tancha", "dongcha",  // 气感系
      "jiaoyi", "qiman", "shuofu", "dingli",       // 神采系
      // 悟性系技能
      "wuxue",    // 武学内功
      "jianding", // 物品鉴定
      "bagua",    // 江湖八卦
      "shili"     // 角色实力
    ];

    // 构建结构: { base: 0, mod: 0, total: 0 }
    for (const sk of skillList) {
      this.skills[sk] = {
        base: 0,  // 由属性计算得出 (在 derivedData)
        mod: 0,   // 由 Active Effects 填充
        total: 0,  // 最终值
        checkMod: 0 // <---专门用于存储“检定修正”的 AE
      };
    }

    // === 3. 构建 Combat 结构 ===
    // combat 在 Schema 中是空容器，全部字段在此以内存属性构建

    // 3.1 简单数值修正 (Simple Modifiers)
    // 初始化为 0 的基础修正值，AE 可通过 system.combat.speed 等路径直接修改
    const simpleCombatStats = [
      "block", "kanpo", "xuzhao", "speed", "dodge", "initiative",
      "def_waigong", "def_neigong", "hit_waigong", "hit_neigong",
      "crit_waigong", "crit_neigong"
    ];

    for (const key of simpleCombatStats) {
      this.combat[key] = 0;
    }

    // 3.2 复合结构修正 (Complex Objects)
    // 需要区分来源的条目使用 { value: 基础, mod: AE修正, total: 最终 } 结构
    const makeRuntimeMod = () => ({ value: 0, mod: 0, total: 0 });

    // A. 武器等级 (Weapon Ranks)
    if (!this.combat.weaponRanks) this.combat.weaponRanks = {};
    const weaponKeys = Object.keys(CONFIG.XJZL?.weaponTypes || {});
    for (const key of weaponKeys) {
      if (key === 'none') continue;
      // 完整结构：value/mod/total + r1/r2 加成 + counts 计数器
      this.combat.weaponRanks[key] = {
        value: 0, // 基础 (Derived)
        mod: 0,   // AE 修正
        total: 0, // 最终
        r1Bonus: 0, // 人级加成
        r2Bonus: 0, // 地级加成
        counts: { t1: 0, t2: 0, t3: 0 } // 计数器
      };
    }

    // B. 伤害修正 (Damages)
    if (!this.combat.damages) this.combat.damages = {};
    // 固定伤害类型
    const dmgKeys = [
      "global", "weapon", "normal", "skill",
      "yang", "yin", "gang", "rou", "taiji",
      "neigong", "waigong"
    ];
    for (const k of dmgKeys) {
      this.combat.damages[k] = makeRuntimeMod();
    }
    // 武器类型伤害 (WeaponTypes)
    this.combat.damages.weaponTypes = {};
    for (const key of weaponKeys) {
      if (key === 'none') continue;
      this.combat.damages.weaponTypes[key] = makeRuntimeMod();
    }

    // C. 抗性 (Resistances)
    if (!this.combat.resistances) this.combat.resistances = {};
    const resKeys = ["global", "bleed", "poison", "fire", "mental", "liushi", "skill", "neigong", "waigong"];
    for (const k of resKeys) {
      this.combat.resistances[k] = makeRuntimeMod();
    }

    // D. 消耗 (Costs)
    if (!this.combat.costs) this.combat.costs = {};
    this.combat.costs.neili = makeRuntimeMod();
    this.combat.costs.rage = makeRuntimeMod();
    this.combat.costs.ultimateRageDiscount = makeRuntimeMod(); //绝招专属怒气减免（至少1）

    // === 4. 挂载 Arts 的运行时字段 ===
    // Schema 中只存基础等级 value，其余字段在此补齐
    for (const art of Object.values(this.arts)) {
      art.mod = 0;
      art.bookBonus = 0;
      art.total = 0;
      art.checkMod = 0;
      art.bookCheck = 0;
    }

    // 初始化衍生容器，防止访问 undefined
    if (!this.cultivation) this.cultivation = {};
    this.cultivation.wuxingBonus = 0;  // 存储计算后的悟性加成

    // === 5. 全局检定与虚招/看破对抗加值（纯内存派生，recalculate 不重置） ===
    // 供手动修正、AE 与 passive 脚本统一写入，避免遍历 stats/skills/arts 污染既有对象结构
    this.checks = {
      checkMod: 0,    // 全局属性/技能检定加值（不含悟性及悟性系技能）
      artMod: 0,      // 全局技艺检定加值
      contestMod: 0   // 全局虚招/看破对抗加值
    };
  }

  /**
   * ------------------------------------------------------------
   * 3. 衍生数据计算 (prepareDerivedData)
   * ------------------------------------------------------------
   * 在 Active Effects 应用之后运行。
   * 负责处理所有复杂的武侠逻辑计算。
   * 
   * 此时 mod/bonus 等字段已包含 AE 修正，可直接参与计算。
   */
  prepareDerivedData() {
    this._applyCustomModifiers(); //应用手动修正 (最优先)
    this._prepareJingmaiState(); // 自动开启奇经八脉，放到这里，因为后续的 Stats 和 Combat 计算都严重依赖奇经八脉是否开启
    this._prepareStatsAndCultivation(); // 步骤A: 静态累加 (Pass 1 独有)
    // this._resetDynamicBonuses();        // 步骤A2: 重置动态加成（因为技艺改为只计算一次，所以不需要了）
    this._prepareArts();                // 步骤B: 技艺(改为只计算一次，但是会导致“通过宏/脚本临时增加技艺等级”的情况，无法触发新的身份头衔，但技艺是个不重要的功能，我们简单处理)
    this._resolveWeaponRankBases();     // 步骤B2: 结算武器等级(Pass 1 独有)
    this._calculateStatsTotals();       // 步骤C: 计算总值
    this._prepareSkills();              // 步骤D: 技能
    this._prepareCombatAndResources();  // 步骤E: 资源与战斗
  }

  /**
   * [公开接口] 重新计算衍生数据
   * 供 Actor 在执行完内功动态脚本 (修改了 mod) 后调用。
   * 
   * 注意：这里【不】调用 _prepareStatsAndCultivation，
   * 从而保证内功的静态加成不会被重复叠加。
   */
  recalculate() {
    this._calculateStatsTotals();      // 重新计算 Total
    this._prepareSkills();             // 重新计算技能
    this._prepareCombatAndResources(); // 重新计算资源与战斗
    this._prepareCultivationTotals(); //计算用于显示的修为数据
  }

  /**
   * 应用手动修正逻辑
   * 遍历数组，修改内存中的 this (即 system)
   */
  _applyCustomModifiers() {
    const groups = this.customModifiers || [];

    for (const group of groups) {
      // 1. 如果整组被禁用，直接跳过
      if (!group.enabled) continue;

      for (const change of group.changes) {
        // 安全检查
        if (!change.key) continue;

        // 2. 获取当前值 (基于 this，即 system)
        // 这个值是 prepareBaseData 初始化后的值 (包含 AE 的修改)
        const current = foundry.utils.getProperty(this, change.key);

        // 3. 累加修正
        // 仅对数值型属性生效，防止错误的 Key 导致 NaN 或报错
        if (typeof current === "number") {
          foundry.utils.setProperty(this, change.key, current + change.value);
        }
      }
    }
  }

  /**
   * [内部步骤 A0] 自动化计算奇经八脉状态
   * 逻辑：根据十二正经开启情况 + 奇珍装备情况，覆写 this.jingmai.extra
   * 
   * @private
   */
  _prepareJingmaiState() {
    const s = this.jingmai.standard;
    const e = this.jingmai.extra;
    const x = this.jingmai.xuanguan;
    const actor = this.parent;

    // =======================================================
    // 1. 定义十二正经的元数据 (Metadata)
    // =======================================================
    // 用于快速统计阴阳数量和关卡层级
    const MERIDIAN_MAP = {
      // --- 第一关 (Tier 1) ---
      hand_shaoyin: { type: "yin", tier: 1 }, // 手少阴心
      foot_shaoyin: { type: "yin", tier: 1 }, // 足少阴肾
      hand_shaoyang: { type: "yang", tier: 1 }, // 手少阳三焦
      foot_shaoyang: { type: "yang", tier: 1 }, // 足少阳胆
      // --- 第二关 (Tier 2) ---
      hand_jueyin: { type: "yin", tier: 2 }, // 手厥阴心包
      foot_jueyin: { type: "yin", tier: 2 }, // 足厥阴肝
      hand_yangming: { type: "yang", tier: 2 }, // 手阳明大肠
      foot_yangming: { type: "yang", tier: 2 }, // 足阳明胃
      // --- 第三关 (Tier 3) ---
      hand_taiyin: { type: "yin", tier: 3 }, // 手太阴肺
      foot_taiyin: { type: "yin", tier: 3 }, // 足太阴脾
      hand_taiyang: { type: "yang", tier: 3 }, // 手太阳小肠
      foot_taiyang: { type: "yang", tier: 3 }  // 足太阳膀胱
    };

    // =======================================================
    // 2. 获取奇珍装备情况 (Qizhen)
    // =======================================================
    // 我们需要知道哪些穴位被插了东西
    // 使用 Set 提高查找性能
    const equippedAcupoints = new Set();
    if (actor) {
      // 遍历所有装备中的奇珍 (qizhen)
      for (const item of actor.itemTypes.qizhen || []) {
        if (item.system.equipped && item.system.acupoint) {
          equippedAcupoints.add(item.system.acupoint);
        }
      }
    }

    // =======================================================
    // 3. 统计当前开启情况 (Statistics)
    // =======================================================
    const stats = {
      yinOpen: 0,     // 打通的阴脉总数 (用于任脉)
      yangOpen: 0,    // 打通的阳脉总数 (用于督脉)

      yinCharged: 0,  // 【既打通+又装奇珍】的阴脉数 (用于阴维脉)
      yangCharged: 0, // 【既打通+又装奇珍】的阳脉数 (用于阳维脉)

      tiers: { 1: 0, 2: 0, 3: 0 },
      yangTiers: { 1: false, 2: false, 3: false },
      yinTiers: { 1: false, 2: false, 3: false }
    };

    for (const [key, meta] of Object.entries(MERIDIAN_MAP)) {
      if (s[key]) { // 只有经脉被打通 (s[key] == true) 才进行统计

        // A. 统计打通数量
        if (meta.type === "yang") stats.yangOpen++;
        if (meta.type === "yin") stats.yinOpen++;

        // B. 统计“充能”数量 (对应武道穴位服食奇珍)
        if (equippedAcupoints.has(key)) {
          if (meta.type === "yang") stats.yangCharged++;
          if (meta.type === "yin") stats.yinCharged++;
        }

        // C. 统计关卡层级 (用于冲脉/带脉/跷脉)
        stats.tiers[meta.tier]++;
        if (meta.type === "yang") stats.yangTiers[meta.tier] = true;
        if (meta.type === "yin") stats.yinTiers[meta.tier] = true;
      }
    }

    // =======================================================
    // 4. 判定奇经八脉 (Logic)
    // =======================================================

    // 督脉 (Du): 打通六条阳脉
    // 效果：全属性+10 (在 _calculateStatsTotals 处理)
    e.du = (stats.yangOpen >= 6);

    // 任脉 (Ren): 打通六条阴脉
    // 效果：全属性+10
    e.ren = (stats.yinOpen >= 6);

    // 冲脉 (Chong): 打通一二三关各一条，并突破生死玄关
    // 效果：气血+200
    // 逻辑：只要每关总数 > 0 且 玄关=true
    e.chong = (stats.tiers[1] > 0 && stats.tiers[2] > 0 && stats.tiers[3] > 0 && x.broken);

    // 带脉 (Dai): 打通第一关，第二关所有经脉 (共8条)
    // 效果：格挡+40
    // 逻辑：第一关4条全通 + 第二关4条全通
    e.dai = (stats.tiers[1] === 4 && stats.tiers[2] === 4);

    // 阳维脉 (Yangwei): 打通四条阳脉，且对应穴位服食奇珍
    // 效果：阳/刚伤害+20
    e.yangwei = (stats.yangCharged >= 4); //只需要判断是否装备奇珍就好，因为没开的我们会阻止他装备

    // 阴维脉 (Yinwei): 打通四条阴脉，且对应穴位服食奇珍
    // 效果：阴/柔伤害+20
    e.yinwei = (stats.yinCharged >= 4);

    // 阳跷脉 (Yangqiao): 打通第一二三关各一条阳脉
    // 效果：速度+1, 先攻+5, 暴击-1
    e.yangqiao = (stats.yangTiers[1] && stats.yangTiers[2] && stats.yangTiers[3]);

    // 阴跷脉 (Yinqiao): 打通第一二三关各一条阴脉
    // 效果：速度+1, 闪避+5, 暴击-1
    e.yinqiao = (stats.yinTiers[1] && stats.yinTiers[2] && stats.yinTiers[3]);
  }

  /**
   * [内部步骤 A] 计算境界、武器等级(Base)、叠加内功静态属性
   * 【只执行一次】
   * 累加型操作 (+=)
   */
  _prepareStatsAndCultivation() {
    const stats = this.stats;
    const actor = this.parent; // 获取 Actor 实例以访问 Items
    const combat = this.combat;
    const arts = this.arts; // 获取技艺容器

    // =======================================================
    // 0. 重置技艺书加成 (防止污染)
    // =======================================================
    // 必须先归零，因为每次 prepareDerivedData 都是基于内存快照
    for (const art of Object.values(arts)) {
      art.bookBonus = 0;
      art.bookCheck = 0;
    }
    // 计数缓存直接挂在 combat.weaponRanks 上，供 _resolveWeaponRankBases 读取
    for (const rankData of Object.values(combat.weaponRanks)) {
      // 初始化计数缓存
      rankData.counts = { t1: 0, t2: 0, t3: 0 };
    }

    // =======================================================
    // 逻辑一：遍历 Items 计算 [境界]、[悟性加成]、[武器等级]
    // =======================================================

    let maxRealmLevel = 0; // 最高境界 (0-7)
    let wuxingBonus = 0;   // 悟性额外加成点数

    // 悟性加成计数器 (受人数限制)
    let wuxingHumanCount = 0; // 人级精通数
    let wuxingEarthCount = 0; // 地级精通数

    if (actor) {
      // actor.itemTypes 由 Foundry 按物品类型预建索引，比遍历 items 列表更快
      const neigongs = actor.itemTypes.neigong || [];
      for (const item of neigongs) {
        // 自动应用属性加成 (仅当内功正在运行 active=true 时)
        if (item.system.active) {
          const bonuses = item.system.current.stats; // 直接读取我们在 Item 里算好的 current

          // 累加到 Actor 的 neigongBonus 上 (分离 mod 字段)
          // 注意：这里我们修改的是 stats.xxx.neigongBonus
          if (bonuses) {
            stats.liliang.neigongBonus = (stats.liliang.neigongBonus || 0) + bonuses.liliang;
            stats.shenfa.neigongBonus = (stats.shenfa.neigongBonus || 0) + bonuses.shenfa;
            stats.tipo.neigongBonus = (stats.tipo.neigongBonus || 0) + bonuses.tipo;
            stats.neixi.neigongBonus = (stats.neixi.neigongBonus || 0) + bonuses.neixi;
            stats.qigan.neigongBonus = (stats.qigan.neigongBonus || 0) + bonuses.qigan;
            stats.shencai.neigongBonus = (stats.shencai.neigongBonus || 0) + bonuses.shencai;
          }
        }

        // ---  圆满加成 (Mastery Bonus) ---
        // 只要达到 Stage 3 (圆满)，无论是否运功，都永久生效
        // 我们直接读取 item.system.masteryStats
        if (item.system.stage >= 3 && item.system.masteryChanges) {
          for (const change of item.system.masteryChanges) {
            if (!change.key || !change.value) continue;

            // 1. 读取 Actor 当前属性值 (可能是 0)
            // 例如 key = "system.stats.liliang.mod"
            // 注意：Foundry 的 DataModel 中，this 就是 system，所以我们去掉 "system." 前缀
            let propPath = change.key;
            if (propPath.startsWith("system.")) {
              propPath = propPath.substring(7); // 去掉 "system."
            }

            // 2. 获取当前值
            const currentVal = foundry.utils.getProperty(this, propPath) || 0;

            // 3. 累加数值
            // 注意：这里修改的是 this (即 system)，
            // 因为 mod 属性在 prepareBaseData 里已经被重置为 0，所以这里累加是安全的
            foundry.utils.setProperty(this, propPath, currentVal + change.value);
          }
        }
        // tier: 1(人), 2(地), 3(天)
        // stage: 1(领), 2(小/掌), 3(圆/精), 4(合)
        const tier = item.system.tier || 1;
        const stage = item.system.stage ?? 0;
        let realm = 0;

        // 境界判定规则
        if (tier === 1) { // 人级
          if (stage === 1) realm = 1;
          if (stage === 2) realm = 2;
          if (stage >= 3) realm = 3;
        } else if (tier === 2) { // 地级
          if (stage === 1) realm = 3;
          if (stage === 2) realm = 4;
          if (stage >= 3) realm = 5;
        } else if (tier === 3) { // 天级
          if (stage === 1) realm = 5;
          if (stage === 2) realm = 6;
          if (stage >= 3) realm = 7;
        }
        // 取最高境界
        if (realm > maxRealmLevel) maxRealmLevel = realm;
      }

      const wuxues = actor.itemTypes.wuxue || [];
      for (const item of wuxues) {
        const moves = item.system.moves || [];
        // 获取书本默认 Tier
        const bookTier = item.system.tier ?? 1;
        // 检查是否排除悟性加成 (轻功和阵法不加)
        const isWuxingExcluded = ["qinggong", "zhenfa"].includes(item.system.category);

        // 遍历每一招
        for (const move of moves) {
          // 同一武学内不同招式的品级可以不同，tier 必须按招式单独读取
          // 若数据迁移不完整，move.tier 可能是 undefined，按 人级(1) 兜底
          const tier = move.tier ?? bookTier;
          // 读取 effectiveStage 而非 computedLevel：
          // 若 mappedStage=5，effectiveStage 为 0，下方 stage >= 2 的判断自然不通过
          const stage = move.effectiveStage || 0;
          const wType = move.weaponType; // 武器类型

          // 悟性加成在此统一统计，不再要求招式带武器类型——规则书写不加，
          // 但 lxx 确认规则书有误，照常计入；仅轻功和阵法仍然除外
          if (!isWuxingExcluded) {
            // 1. 统计悟性加成 (需达到 精通/Stage>=3)
            if (stage >= 3) {
              if (tier === 1) wuxingHumanCount++;
              if (tier === 2) wuxingEarthCount++;
              if (tier === 3) wuxingBonus += 1; // 天级精通 +1
            }
            if (stage >= 4 && tier === 3) wuxingBonus += 1; // 天级合一 +1
          }

          if (wType && wType !== 'none') { //确实存在不带武器类型的招式

            // 2. 统计武器积分 (Tier 1/2/3 分组计数)
            if (combat.weaponRanks[wType]) {
              const counts = combat.weaponRanks[wType].counts;
              // 梯度1: 掌握(Stage>=2)
              if (stage >= 2) counts.t1++;
              // 梯度2: 精通(Stage>=3) 且 地级以上
              if (stage >= 3 && tier >= 2) counts.t2++;
              // 梯度3: 合一(Stage>=4) 且 天级
              if (stage >= 4 && tier >= 3) counts.t3++;
            }
          }
        }
      }

      // --- 技艺书 (art_book) 统计 ---
      const artBooks = actor.itemTypes.art_book || [];

      for (const book of artBooks) {
        // 安全检查：书本对应的技艺类型是否存在
        const type = book.system.artType;
        if (arts[type]) {
          // 累加书本计算好的加成
          // book.system.totalLevelBonus 需在 ArtBookDataModel 中计算
          arts[type].bookBonus += (book.system.totalLevelBonus || 0);
          arts[type].bookCheck += (book.system.totalCheckBonus || 0);
        }
      }

    }

    // --- 结算：境界与悟性 ---

    // 1. 设置当前境界 (内存值)
    this.cultivation.realmLevel = maxRealmLevel;

    // 2. 计算悟性总加成
    wuxingBonus += maxRealmLevel; // 境界加成 (1级+1)
    wuxingBonus += Math.min(wuxingHumanCount, 10); // 人级上限 10
    wuxingBonus += Math.min(wuxingEarthCount, 10); // 地级上限 10
    this.cultivation.wuxingBonus = wuxingBonus;
  }

  /**
   * [内部步骤 A2] 重置动态加成
   * 应该不需要了，因为我们只运行一次技艺的运算
   */
  // _resetDynamicBonuses() {
  //   // 1. 重置属性上的身份加成
  //   for (const stat of Object.values(this.stats)) {
  //     if (typeof stat === 'object' && 'value' in stat) {
  //       stat.identityBonus = 0;
  //     }
  //   }
  //   // 2. 重置武器等级上的身份加成 (这是最重要的)
  //   for (const rankData of Object.values(this.combat.weaponRanks)) {
  //     rankData.r2Bonus = 0;
  //   }
  // }

  /**
   * [内部步骤B] 计算技艺最终等级 & 应用身份数值加成
   * 纯逻辑层：不包含任何 UI/文本/翻译处理
   */
  _prepareArts() {
    const arts = this.arts;
    const config = CONFIG.XJZL.artIdentities || {};

    // 内存容器：只存储当前激活的【最高身份配置对象】
    // 供 Sheet 读取用来判断显示哪个头衔，也供宏脚本读取
    this.activeIdentities = {};

    for (const [artKey, artData] of Object.entries(arts)) {
      // 1. 计算技艺 Total (Value + Mod + Book)
      let rawTotal = (artData.value || 0) + (artData.mod || 0) + (artData.bookBonus || 0);

      // 2. 封顶逻辑 (0-10)
      artData.total = Math.min(10, Math.max(0, rawTotal));

      // 3. 身份匹配逻辑
      const identities = config[artKey] || [];

      // 筛选出所有达成的身份 (Level <= Total)
      // 例如：等级5，会筛选出 [1级身份, 3级身份, 5级身份]
      const earnedIdentities = identities.filter(id => artData.total >= id.level);

      if (earnedIdentities.length > 0) {
        // A. 记录最高身份 (Raw Config) 到内存，供 Sheet 使用
        // 这样 Sheet 只需要拿着 titleKey 去翻译，不用重算一遍逻辑
        const currentIdentity = earnedIdentities[earnedIdentities.length - 1];
        this.activeIdentities[artKey] = {
          highest: currentIdentity,
          all: earnedIdentities // 这里包含了从低到高的所有身份配置
        };

        // B. 叠加数值加成 (遍历所有达成的身份)
        for (const id of earnedIdentities) {
          if (id.bonuses) {
            for (const [propKey, value] of Object.entries(id.bonuses)) {

              // 逻辑 A: 增加属性 (使用 identityBonus 桶)
              // 对应 Config 如: "stats.liliang": 5
              if (propKey.startsWith("stats.") && !propKey.endsWith(".mod")) {
                const statName = propKey.split(".")[1];
                const stat = this.stats[statName];
                // 安全检查：确保属性存在
                if (stat) {
                  stat.identityBonus = (stat.identityBonus || 0) + value;
                }
              }
              // 逻辑 B: 增加其他数值 (直接修改 System)
              // 对应 Config 如: "combat.weaponRanks.blade.r2Bonus": 1
              // 对应 Config 如: "arts.duanzao.checkMod": 2
              else {
                const currentVal = foundry.utils.getProperty(this, propKey);
                // 仅当目标是数字时才修正，防止配错 Key 炸锅
                if (typeof currentVal === "number") {
                  foundry.utils.setProperty(this, propKey, currentVal + value);
                }
              }
            }
          }
        }
      }
    }
  }

  /**
   * [内部步骤B2] 结算武器等级
   */
  _resolveWeaponRankBases() {
    const combat = this.combat;

    for (const rankData of Object.values(combat.weaponRanks)) {
      // 1. 读取缓存 (来自 _prepareStatsAndCultivation)
      const counts = rankData.counts || { t1: 0, t2: 0, t3: 0 };

      // 2. 套用原公式
      // r1Bonus: 静态，来自 DataModel/背景
      const r1 = Math.min(counts.t1 + (rankData.r1Bonus || 0), 4);

      // r2Bonus: 动态，已在 _prepareArts 中被身份加成累加，此处只读取
      const r2 = Math.min(counts.t2 + (rankData.r2Bonus || 0), 4);

      // r3: 天级无上限
      const r3 = counts.t3;

      // 3. 写入结果
      rankData.value = r1 + r2 + r3;
    }
  }

  /**
   * [内部步骤 C] 计算七维属性最终值 (Totals)
   * 【可重复执行】
   * 职责：覆盖型操作 (=)
   */
  _calculateStatsTotals() {
    const stats = this.stats;
    const jingmai = this.jingmai;
    const wuxingBonus = this.cultivation.wuxingBonus || 0; // 读取 A 步骤存的值

    // ===========================================
    // 1. 计算经脉提供的自由属性点
    // ===========================================
    let jingmaiFreePoints = 0;
    const s = jingmai.standard;
    const x = jingmai.xuanguan;

    // 第一关 (每个 +5)
    if (s.hand_shaoyin) jingmaiFreePoints += 5;
    if (s.foot_shaoyin) jingmaiFreePoints += 5;
    if (s.hand_shaoyang) jingmaiFreePoints += 5;
    if (s.foot_shaoyang) jingmaiFreePoints += 5;

    // 第二关 (每个 +10)
    if (s.hand_jueyin) jingmaiFreePoints += 10;
    if (s.foot_jueyin) jingmaiFreePoints += 10;
    if (s.hand_yangming) jingmaiFreePoints += 10;
    if (s.foot_yangming) jingmaiFreePoints += 10;

    // 第三关 (每个 +20)
    if (s.hand_taiyin) jingmaiFreePoints += 20;
    if (s.foot_taiyin) jingmaiFreePoints += 20;
    if (s.hand_taiyang) jingmaiFreePoints += 20;
    if (s.foot_taiyang) jingmaiFreePoints += 20;

    // 生死玄关突破 (自由属性 +100)
    if (x.broken) jingmaiFreePoints += 100;

    // ===========================================
    // 2. 处理任督二脉的全属性加成 (只计算数值，不写入mod， 写入mod会被重复计算)
    // ===========================================
    const e = jingmai.extra;
    let meridianAllStatBonus = 0;
    // 督脉/任脉 基础全属性+10
    if (e.du) meridianAllStatBonus += 10;
    if (e.ren) meridianAllStatBonus += 10;

    // ===========================================
    // 3. 计算悟性 (含玄关上限逻辑)
    // ===========================================
    const wuxingBase = stats.wuxing.value || 0;
    const wuxingMod = stats.wuxing.mod || 0;
    const wuxingTotal = wuxingBase + wuxingMod + wuxingBonus;

    // 上限逻辑: 读取 jingmai.xuanguan.broken
    const wuxingLimit = x.broken ? 40 : 30;
    const breakLimit = stats.wuxing.breakLimit || 0;
    stats.wuxing.total = Math.min(wuxingTotal, wuxingLimit) + breakLimit;

    // ===========================================
    // 4. 计算剩余自由属性点
    // ===========================================
    let totalAssigned = 0;
    for (const [key, stat] of Object.entries(stats)) {
      if (key === 'wuxing' || key === 'freePoints') continue;
      totalAssigned += (stat.assigned || 0);
    }
    // 剩余点数 = (初始 + AE + 经脉赠送) - 已分配
    const freePool = (stats.freePoints.value || 0) + (stats.freePoints.mod || 0) + jingmaiFreePoints;
    stats.freePoints.total = Math.max(0, freePool - totalAssigned);

    // ===========================================
    // 5. 处理其他六维属性 Total
    // ===========================================
    for (const [key, stat] of Object.entries(stats)) {
      if (key === 'wuxing' || key === 'freePoints') continue;

      // Total = 基础值 + 已分配 + mod(AE/脚本修正) + 内功加成 + 身份加成 + 任督全属性加成
      stat.total = (stat.value || 0) + (stat.assigned || 0) + (stat.mod || 0) + (stat.neigongBonus || 0) + (stat.identityBonus || 0) + meridianAllStatBonus;

      // TODO 属性小于0 死亡
    }
  }

  /**
   * [内部步骤 D] 计算技能 (Skills)
   * 【可重复执行】
   * 依赖：stats.total
   */
  _prepareSkills() {
    // 快捷引用 (S for Stats) - 使用已计算好的 total
    const stats = this.stats;
    const S = {
      wuxing: stats.wuxing.total,
      liliang: stats.liliang.total,
      shenfa: stats.shenfa.total,
      neixi: stats.neixi.total,
      tipo: stats.tipo.total,
      qigan: stats.qigan.total,
      shencai: stats.shencai.total
    };

    // =======================================================
    // 计算属性技能 (Skills)
    // 此时 mod 字段已被 AE 填充
    // =======================================================
    const calcSkill = (key, statVal, isFlat = false) => {
      const skill = this.skills[key];
      // 防止重算时没有初始化
      if (!skill) return;
      // 悟性系直接等于属性值，其他系除以 10
      skill.base = isFlat ? statVal : Math.floor(statVal / 10);
      skill.total = skill.base + (skill.mod || 0); // mod 来自 AE
    };

    // 执行计算
    // 力量系
    calcSkill("jiaoli", S.liliang); calcSkill("zhengtuo", S.liliang); calcSkill("paozhi", S.liliang); calcSkill("qinbao", S.liliang);
    // 身法系
    calcSkill("qianxing", S.shenfa); calcSkill("qiaoshou", S.shenfa); calcSkill("qinggong", S.shenfa); calcSkill("mashu", S.shenfa);
    // 体魄系
    calcSkill("renxing", S.tipo); calcSkill("biqi", S.tipo); calcSkill("rennai", S.tipo); calcSkill("ningxue", S.tipo);
    // 内息系
    calcSkill("liaoshang", S.neixi); calcSkill("chongxue", S.neixi); calcSkill("lianxi", S.neixi); calcSkill("duqi", S.neixi);
    // 气感系
    calcSkill("dianxue", S.qigan); calcSkill("zhuizong", S.qigan); calcSkill("tancha", S.qigan); calcSkill("dongcha", S.qigan);
    // 神采系
    calcSkill("jiaoyi", S.shencai); calcSkill("qiman", S.shencai); calcSkill("shuofu", S.shencai); calcSkill("dingli", S.shencai);
    // 悟性系
    calcSkill("wuxue", S.wuxing, true); calcSkill("jianding", S.wuxing, true); calcSkill("bagua", S.wuxing, true); calcSkill("shili", S.wuxing, true);
  }

  /**
   * [内部步骤 E] 计算资源与战斗面板
   * 【可重复执行】
   * 依赖：stats.total, skills.total
   */
  _prepareCombatAndResources() {
    const jingmai = this.jingmai;
    const s = jingmai.standard;
    const e = jingmai.extra;
    const x = jingmai.xuanguan;
    const stats = this.stats;
    const combat = this.combat;
    const resources = this.resources;

    // 快捷引用
    const S = {
      liliang: stats.liliang.total,
      shenfa: stats.shenfa.total,
      neixi: stats.neixi.total,
      tipo: stats.tipo.total,
      qigan: stats.qigan.total,
      shencai: stats.shencai.total,
      renxing: this.skills.renxing.total, // 韧性
      ningxue: this.skills.ningxue.total  // 凝血
    };

    // 1. 经脉资源加成 (HP/MP)
    // ==========================

    // =======================================================
    // 初始化临时变量 (Bonuses)
    // 每次函数运行时，这些变量都会归零，确保不会重复叠加
    // =======================================================
    // 资源类
    let hpAdd = 0;
    let mpAdd = 0;

    // 战斗属性类 (用于暂存经脉带来的数值变化)
    const bonuses = {
      // 基础
      block: 0, kanpo: 0, xuzhao: 0, speed: 0, dodge: 0, initiative: 0,
      // 攻防
      defWaigong: 0, defNeigong: 0, hitWaigong: 0, hitNeigong: 0,
      critWaigong: 0, critNeigong: 0,
      // 伤害
      skillDmg: 0, yang: 0, yin: 0, gang: 0, rou: 0
    };

    // =======================================================
    // 2. 累加经脉效果 (只修改临时变量)
    // =======================================================

    // --- 第一关 ---
    if (s.hand_shaoyin) { hpAdd += 10; bonuses.critWaigong -= 1; }              // 手少阴心经: 气血+10, 外功暴击骰-1
    if (s.foot_shaoyin) { mpAdd += 5; bonuses.block += 5; }                    // 足少阴肾经: 内力+5, 格挡值+5
    if (s.hand_shaoyang) { hpAdd += 10; bonuses.hitWaigong += 5; bonuses.hitNeigong += 5; }               // 手少阳三焦经: 气血+10, 命中+5
    if (s.foot_shaoyang) { mpAdd += 5; bonuses.speed += 1; bonuses.initiative += 1; } // 足少阳胆经: 内力+5, 速度+1, 先攻+1

    // --- 第二关 ---
    if (s.hand_jueyin) { hpAdd += 30; bonuses.dodge += 5; }                    // 手厥阴心包经: 气血+30, 闪避+5
    if (s.foot_jueyin) { mpAdd += 15; bonuses.skillDmg += 5; }                 // 足厥阴肝经: 内力+15, 招式伤害+5
    if (s.hand_yangming) { hpAdd += 30; bonuses.defWaigong += 5; bonuses.defNeigong += 5; } // 手阳明大肠经: 气血+30, 内外防御+5
    if (s.foot_yangming) { mpAdd += 15; bonuses.critNeigong -= 2; }              // 足阳明胃经: 内力+15, 内功暴击骰-2

    // --- 第三关 ---
    if (s.hand_taiyin) { // 手太阴肺经: 气血+60, 外暴-1, 内暴-2, 命中+10
      hpAdd += 60; bonuses.critWaigong -= 1; bonuses.critNeigong -= 2; bonuses.hitWaigong += 10; bonuses.hitNeigong += 10;
    }
    if (s.foot_taiyin) { // 足太阴脾经: 内力+30, 先攻+5, 闪避+10, 虚招+1
      mpAdd += 30; bonuses.initiative += 5; bonuses.dodge += 10; bonuses.xuzhao += 1;
    }
    if (s.hand_taiyang) { // 手太阳小肠经: 气血+60, 外暴-1, 内暴-2, 招式伤害+10
      hpAdd += 60; bonuses.critWaigong -= 1; bonuses.critNeigong -= 2; bonuses.skillDmg += 10;
    }
    if (s.foot_taiyang) { // 足太阳膀胱经: 内力+30, 速度+2, 格挡+10, 看破+1
      mpAdd += 30; bonuses.speed += 2; bonuses.block += 10; bonuses.kanpo += 1;
    }

    // --- 奇经八脉 ---
    if (e.chong) hpAdd += 200; // 冲脉: 气血上限+200
    if (e.dai) bonuses.block += 40; // 带脉: 格挡值+40

    // 阳维: 阳/刚 +20
    if (e.yangwei) { bonuses.yang += 20; bonuses.gang += 20; }
    // 阴维: 阴/柔 +20
    if (e.yinwei) { bonuses.yin += 20; bonuses.rou += 20; }

    // 阳跷: 速度+1, 先攻+5, 暴击-1
    if (e.yangqiao) { bonuses.speed += 1; bonuses.initiative += 5; bonuses.critWaigong -= 1; bonuses.critNeigong -= 1; }
    // 阴跷: 速度+1, 闪避+5, 暴击-1
    if (e.yinqiao) { bonuses.speed += 1; bonuses.dodge += 5; bonuses.critWaigong -= 1; bonuses.critNeigong -= 1; }

    // --- 生死玄关 ---
    if (x.broken) {
      hpAdd += 100; mpAdd += 100;
      bonuses.block += 100;
      bonuses.kanpo += 3; //看破+3
      bonuses.xuzhao += 3; //虚招+3
    }

    // =======================================================
    // 计算资源与战斗面板 (Combat & Resources)
    // =======================================================

    // 1. 资源上限计算 (Resource Max)
    // ------------------------------------
    // HP = 体魄*4 + 力量*1 + 额外 + 经脉加成(Temp)
    let hpMax = Math.floor(S.tipo * 4 + S.liliang * 1 + (resources.hp.bonus || 0) + hpAdd);
    // 处理失血
    const actor = this.parent;
    // 确保 bloodLossLevel 已经在 Actor.prepareBaseData 的 numericCombatFlags 里注册过
    const bloodLoss = actor?.xjzlStatuses?.bloodLossLevel || 0;

    if (bloodLoss > 0) {
      // 计算扣除比例 (例如 3层 = 0.3)
      // Math.min(1, ...) 防止超过 100% 导致负血量（虽然归零也死了）
      const penaltyRatio = Math.min(1, bloodLoss * 0.1);

      // 应用扣除
      hpMax = Math.floor(hpMax * (1 - penaltyRatio));
    }
    // 赋值 (保底为 0)
    resources.hp.max = Math.max(0, hpMax);

    // MP = 内息*1 + 额外
    resources.mp.max = Math.floor(S.neixi * 1 + (resources.mp.bonus || 0) + mpAdd);
    // 怒气上限固定
    resources.rage.max = 10;
    // 酒量 = 体魄 + bonus
    resources.alcohol.max = Math.max(0, S.tipo + (resources.alcohol.bonus || 0));
    // 饱食度 = 基础100 + bonus
    resources.satiety.max = Math.max(0, 100 + (resources.satiety.bonus || 0));


    // 2. 抗性计算 (Resistances)
    // ------------------------------------
    const res = combat.resistances;
    // 毒素抗性: 基础(韧性) + Mod
    res.poison.total = S.renxing + (res.poison.mod || 0);
    // 流血抗性: 基础(凝血) + Mod
    res.bleed.total = S.ningxue + (res.bleed.mod || 0);
    // 其他抗性: 基础0 + Mod
    res.fire.total = 0 + (res.fire.mod || 0);
    res.mental.total = 0 + (res.mental.mod || 0);
    res.global.total = 0 + (res.global.mod || 0);
    res.neigong.total = 0 + (res.neigong.mod || 0);
    res.waigong.total = 0 + (res.waigong.mod || 0);
    // 流失/招式抗性此前漏算，导致写入 .mod 的 AE(如流失抗性药品)完全不生效
    res.liushi.total = 0 + (res.liushi.mod || 0);
    res.skill.total = 0 + (res.skill.mod || 0);

    // 3. 武器等级修正与伤害计算 (Weapon Ranks & Dmg)
    // ------------------------------------
    let maxGenericDmgBonus = 0;

    for (const [key, rankData] of Object.entries(combat.weaponRanks)) {
      // Total = Base(武学计算) + Mod(AE)
      rankData.total = (rankData.value || 0) + (rankData.mod || 0);
      const rank = rankData.total;

      // 伤害加成逻辑 (断层式暴涨: 4级=4, 5级=10, 9级=27)
      let dmg = 0;
      if (rank <= 4) {
        dmg = rank * 1;
      } else if (rank <= 8) {
        dmg = rank * 2;
      } else {
        dmg = rank * 3;
      }

      // 如果这个武器伤害加成比通用的高，记录下来 (通用战斗面板显示用)
      if (dmg > maxGenericDmgBonus) maxGenericDmgBonus = dmg;
    }

    // 4. 伤害修正汇总 (Damage Bonuses)
    // ------------------------------------
    const dmg = combat.damages;
    // Total = Value(基础) + Mod(AE)
    dmg.global.total = (dmg.global.value || 0) + (dmg.global.mod || 0);

    // Weapon Damage Total 仅修正，默认0
    dmg.weapon.total = dmg.weapon.mod || 0;
    // === 计算特定武器类型的增伤  ===
    // 遍历 weaponTypes 下的所有字段
    if (dmg.weaponTypes) {
      for (const [typeKey, typeData] of Object.entries(dmg.weaponTypes)) {
        // 计算 Total = Value (天赋/基础) + Mod (AE/装备)
        typeData.total = (typeData.value || 0) + (typeData.mod || 0);
      }
    }

    // 公式: Value + Mod(AE) + Bonus(Jingmai)

    dmg.skill.total = (dmg.skill.value || 0) + (dmg.skill.mod || 0) + bonuses.skillDmg;
    dmg.yang.total = (dmg.yang.value || 0) + (dmg.yang.mod || 0) + bonuses.yang;
    dmg.gang.total = (dmg.gang.value || 0) + (dmg.gang.mod || 0) + bonuses.gang;
    dmg.yin.total = (dmg.yin.value || 0) + (dmg.yin.mod || 0) + bonuses.yin;
    dmg.rou.total = (dmg.rou.value || 0) + (dmg.rou.mod || 0) + bonuses.rou;

    // 其他类型 (太极和平A伤害，目前没有经脉加成)
    for (const k of ["taiji", "normal", "neigong", "waigong"]) {
      dmg[k].total = (dmg[k].value || 0) + (dmg[k].mod || 0);
    }

    // 5. 战斗属性计算 (Combat Stats)
    // ------------------------------------
    // 基础

    // 架招逻辑处理 (Stance Logic)
    let stanceBlockValue = 0; // 架招【额外】提供的格挡值

    // 1. 获取数据
    const stanceMoveId = this.martial.stance;      // Move ID
    const stanceItemId = this.martial.stanceItemId;// Item ID
    const isStanceActive = this.martial.stanceActive;

    // 2. 获取 Flag: 是否允许被动格挡
    // 假设你的 Actor 逻辑已经处理好 Flags 并挂在 actor.xjzlStatuses 上
    const hasPassiveBlock = actor?.xjzlStatuses?.passiveBlock || false;

    // 3. 计算架招本身的强度 (仅当架招开启且ID有效时)
    if (isStanceActive && stanceItemId && stanceMoveId && actor) {
      // 直接通过 ID 获取物品，不再遍历整个背包
      const stanceItem = actor.items.get(stanceItemId);

      // 只有物品存在且装备中(可选)才生效
      if (stanceItem) {
        // 在物品里找招式 (find 是必须的，但只在一个物品的moves里找，极快)
        const move = stanceItem.system.moves.find(m => m.id === stanceMoveId);

        if (move) {
          // 公式: Base + Growth * (Level - 1)
          const lvl = Math.max(1, move.computedLevel || 1);
          const base = move.calculation.base || 0;
          const growth = move.calculation.growth || 0;

          stanceBlockValue = base + growth * (lvl - 1);
        }
      }
    }

    // 计算最终格挡总值 (Total Block)
    // ------------------------------------
    // 基础格挡 = combat.block (AE/修正组写入) + bonuses.block (经脉加成)
    // 武器装备与架招的格挡值在下方 blockTotal 中另行累加
    const baseBlock = (combat.block || 0) + bonuses.block;

    // 架招提供的格挡值单独记录（供面板区分"其中架招占多少"），仅存在于内存，不入 Schema
    combat.stanceBlockValue = 0;

    let equipmentBlock = 0;
    if (actor) {
      // 遍历所有 weapon 物品
      const weapons = actor.itemTypes.weapon || [];

      for (const w of weapons) {
        // 只有已装备 (equipped) 的武器才提供格挡
        if (w.system.equipped) {
          equipmentBlock += (w.system.block || 0);
        }
      }
    }

    if (isStanceActive) {
      // 情况 1: 架招开启
      // Total = 基础(含装备/经脉) + 架招本体强度
      combat.blockTotal = baseBlock + stanceBlockValue + equipmentBlock;
      combat.stanceBlockValue = stanceBlockValue;
    } else if (hasPassiveBlock) {
      // 情况 2: 架招关闭，但有“被动格挡”特效 (如密宗瑜伽内功)
      // Total = 基础(含装备/经脉)
      combat.blockTotal = baseBlock + equipmentBlock;
    } else {
      // 情况 3: 架招关闭，且无特殊特效
      // Total = 0 (所有格挡失效)
      combat.blockTotal = 0;
    }

    // 看破的基础值=武学内功；虚招/看破均叠加全局对抗加值（不重复作用于属性/技能对抗）
    const contestMod = this.checks?.contestMod || 0;
    const kanpoBase = this.skills.wuxue?.total || 0;
    combat.kanpoTotal = kanpoBase + (combat.kanpo || 0) + bonuses.kanpo + contestMod;
    combat.xuzhaoTotal = (combat.xuzhao || 0) + bonuses.xuzhao + contestMod;

    // 速度 (基础5 + 轻功/2 + 修正)
    // 注意：this.skills.qinggong.total 必须在步骤C已计算
    combat.speedTotal = Math.floor(5 + (this.skills.qinggong.total / 2) + (combat.speed || 0) + bonuses.speed);

    // =======================================================
    // 处理 "下盘不稳"和“速度归零” 状态 (Speed Penalty)
    // =======================================================
    // 直接读取原始 Flag
    const isUnstable = this.parent?.getFlag("xjzl-system", "unstable");

    if (isUnstable) {
      // 规则：移动速度减半（向下取整）
      combat.speedTotal = Math.floor(combat.speedTotal / 2);
    }

    // 2. 处理 "强制归零" (Force Zeros)
    if (actor?.getFlag("xjzl-system", "forceSpeedZero")) {
      combat.speedTotal = 0;
    }

    // 闪避 (基础10 + 身法/4 + 修正)
    combat.dodgeTotal = Math.floor(10 + (S.shenfa / 4) + (combat.dodge || 0) + bonuses.dodge);

    // 处理闪避归零状态
    if (actor?.getFlag("xjzl-system", "forceDodgeZero")) {
      combat.dodgeTotal = 0;
    }

    // 先攻 (身法 + 修正)
    combat.initiativeTotal = Math.floor((S.shenfa / 10) + (combat.initiative || 0) + bonuses.initiative);

    // 士气影响暴击
    // const moraleCritMod = Math.floor((resources.morale.value || 0) / 10);
    // 士气不影响全局暴击，不在这里计算了

    // 攻防面板
    combat.defWaigongTotal = Math.floor(S.tipo / 5 + (combat.def_waigong || 0) + bonuses.defWaigong);
    combat.defNeigongTotal = Math.floor(S.neixi / 3 + (combat.def_neigong || 0) + bonuses.defNeigong);
    combat.hitWaigongTotal = Math.floor(S.shenfa / 2 + (combat.hit_waigong || 0) + bonuses.hitWaigong);
    combat.hitNeigongTotal = Math.floor(S.qigan / 2 + (combat.hit_neigong || 0) + bonuses.hitNeigong);

    // =======================================================
    // 处理 "破甲" 状态 
    // =======================================================
    // 必须在算出 Total 之后进行判定
    // 直接读取原始 Flag
    const isBroken = actor?.getFlag("xjzl-system", "brokenDefense");

    if (isBroken) {
      combat.defWaigongTotal = 0;
      // combat.defNeigongTotal = 0; // 如果需要破内防
    }

    //消耗减少
    combat.costs.neili.total = (combat.costs.neili.value || 0) + (combat.costs.neili.mod || 0);
    combat.costs.rage.total = (combat.costs.rage.value || 0) + (combat.costs.rage.mod || 0);
    combat.costs.ultimateRageDiscount.total = (combat.costs.ultimateRageDiscount.value || 0) + (combat.costs.ultimateRageDiscount.mod || 0);

    // 暴击 (基础20 - 属性加成 + 修正) *越低越好*
    // 士气不影响全局暴击，不在此计算；结果最小限制为 0
    combat.critWaigongTotal = Math.max(0, 20 - Math.floor(S.liliang / 20) + (combat.crit_waigong || 0) + bonuses.critWaigong);
    combat.critNeigongTotal = Math.max(0, 20 - Math.floor(S.qigan / 20) + (combat.crit_neigong || 0) + bonuses.critNeigong);
  }

  /**
   * 计算内功对招式的伤害系数加成
   * @param {String} moveElement - 招式的五行属性 (yin, yang, gang, rou, taiji, none)
   * @returns {Number} 加成系数 (例如 0.2 或 0.1)
   */
  getNeigongDamageBonus(moveElement) {
    if (!moveElement || moveElement === "none") return 0;

    // 1. 获取当前运行内功的属性
    // 我们需要从 parent (Actor) 获取 Item，因为 DataModel 本身不存 Item 数据
    const actor = this.parent;
    if (!actor) return 0;

    const activeNeigongId = this.martial.active_neigong;
    if (!activeNeigongId) return 0;

    const neigong = actor.items.get(activeNeigongId);
    if (!neigong) return 0;

    const neigongElement = neigong.system.element; // yin, yang, taiji
    // 如果内功也是无属性，直接不提供任何加成
    if (neigongElement === "none") return 0;

    // 2. 根据规则判定加成
    let bonus = 0;

    // 规则 A: 阴柔内功 (yin)
    // 施展 阴(yin)、柔(rou) -> +0.2
    // 施展 太极(taiji) -> +0.1
    if (neigongElement === "yin") {
      if (["yin", "rou"].includes(moveElement)) bonus = 0.2;
      else if (moveElement === "taiji") bonus = 0.1;
    }

    // 规则 B: 阳刚内功 (yang)
    // 施展 阳(yang)、刚(gang) -> +0.2
    // 施展 太极(taiji) -> +0.1
    else if (neigongElement === "yang") {
      if (["yang", "gang"].includes(moveElement)) bonus = 0.2;
      else if (moveElement === "taiji") bonus = 0.1;
    }

    // 规则 C: 太极内功 (taiji)
    // 施展 太极(taiji) -> +0.2
    // 施展 阴/柔/阳/刚 -> +0.1
    else if (neigongElement === "taiji") {
      if (moveElement === "taiji") bonus = 0.2;
      else if (["yin", "yang", "gang", "rou"].includes(moveElement)) bonus = 0.1;
    }

    return bonus;
  }

  /**
   * 计算总修为与丹田占用 
   * 总修为 = 丹田存量 + 已投入到物品中的修为
   */
  _prepareCultivationTotals() {
    const cult = this.cultivation;
    const actor = this.parent;
    if (!actor) return;

    // --- A. 初始化总值 (基数 = 当前丹田里的存量) ---
    // 这些属性仅挂载在内存中，不存数据库
    cult.generalTotal = cult.general || 0;
    cult.neigongTotal = cult.neigong || 0;
    cult.wuxueTotal = cult.wuxue || 0;
    cult.artsTotal = cult.arts || 0;

    // --- B. 遍历所有物品，累加“已投入”的修为 ---
    // 1. 内功 (Neigong)
    const neigongs = actor.itemTypes.neigong || [];
    for (const item of neigongs) {
      const invested = item.system.xpInvested || 0;
      if (invested <= 0) continue;

      // 读取专属投入 (默认为0)
      const bd = item.system.sourceBreakdown || {};
      const spec = bd.specific || 0;
      // 计算通用投入 (总投入 - 专属)，并防止负数
      const gen = Math.max(0, invested - spec);

      cult.neigongTotal += spec; // 累加到内功专属总额
      cult.generalTotal += gen;  // 累加到通用总额
    }

    // 2. 武学 (Wuxue) - 遍历招式
    const wuxues = actor.itemTypes.wuxue || [];
    for (const item of wuxues) {
      const moves = item.system.moves || [];
      for (const move of moves) {
        const invested = move.xpInvested || 0;
        if (invested <= 0) continue;

        const bd = move.sourceBreakdown || {};
        const spec = bd.specific || 0;
        const gen = Math.max(0, invested - spec);

        cult.wuxueTotal += spec;
        cult.generalTotal += gen;
      }
    }

    // 3. 技艺书 (Art Books)
    const books = actor.itemTypes.art_book || [];
    for (const item of books) {
      const invested = item.system.xpInvested || 0;
      if (invested <= 0) continue;

      const bd = item.system.sourceBreakdown || {};
      const spec = bd.specific || 0;
      const gen = Math.max(0, invested - spec);

      cult.artsTotal += spec;
      cult.generalTotal += gen;
    }

    // 4. 经脉（Jingmai）
    const attempts = this.jingmai?.attempts || {};
    let jingmaiAttempts = 0;

    for (const v of Object.values(attempts)) {
      const n = Number(v) || 0;
      if (n > 0) jingmaiAttempts += n;
    }

    const jingmaiSpent = jingmaiAttempts * 500;

    cult.generalTotal += jingmaiSpent;

    // --- C. 汇总全系统总修为 (Grand Total) ---
    cult.all = cult.general + cult.neigong + cult.wuxue + cult.arts;

    // --- D. 计算丹田容量 (依赖最终体魄) ---
    const tipoVal = this.stats.tipo.total || 0;
    cult.storageMax = (tipoVal * 200) + 5000;

    // --- E. 计算百分比 ---
    cult.storagePercent = cult.storageMax > 0
      ? Math.max(0, Math.min(100, (cult.all / cult.storageMax) * 100))
      : 0;
  }
}
