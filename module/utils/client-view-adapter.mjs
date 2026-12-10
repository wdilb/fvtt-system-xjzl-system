/**
 * 创建系统与客户端视图提供者之间的版本化通用注册接口。
 * 系统只查询交互与视觉能力，不接触视图实现或其私有对象。
 */
export function createClientViewAdapterApi({ getAuraVisual = null } = {}) {
  let provider = null;
  const registrations = [];
  const data = Object.freeze({ getAuraVisual });

  const resolveProvider = requireActive => {
    if (!provider) return null;
    if (!requireActive) return provider;
    try {
      return provider.isActive?.() ? provider : null;
    } catch (error) {
      console.warn("XJZL | 客户端视图状态查询失败。", error);
      return null;
    }
  };

  const invoke = (capability, args, requireActive) => {
    const activeProvider = resolveProvider(requireActive);
    const method = activeProvider?.[capability];
    if (typeof method !== "function") return { status: "unhandled" };
    try {
      return { status: "handled", value: method.apply(activeProvider, args) };
    } catch (error) {
      console.warn(`XJZL | 客户端视图能力「${capability}」执行失败。`, error);
      return { status: "error", error };
    }
  };

  return Object.freeze({
    version: 1,
    data,
    /**
     * 注册当前客户端视图提供者。isActive() 表示其当前接管画布；接管后，接入方须提供
     * 系统所需的交互与表现能力。本接口能力范围以当前完整提供者的系统需求为准。
     */
    registerProvider(candidate) {
      if (!candidate || candidate.version !== 1 || typeof candidate.isActive !== "function") {
        throw new TypeError("客户端视图提供者必须声明 version 1 和 isActive()。");
      }
      const registration = {candidate};
      registrations.push(registration);
      provider = candidate;
      globalThis.Hooks?.callAll?.("xjzl.viewAdapterProviderChanged", true);
      let registered = true;
      return () => {
        if (!registered) return;
        registered = false;
        const wasCurrent = registrations.at(-1) === registration;
        const index = registrations.indexOf(registration);
        if (index >= 0) registrations.splice(index, 1);
        if (!wasCurrent) return;
        provider = registrations.at(-1)?.candidate ?? null;
        globalThis.Hooks?.callAll?.("xjzl.viewAdapterProviderChanged", Boolean(provider));
      };
    },
    isActive() {
      return Boolean(resolveProvider(true));
    },
    hasCapability(capability) {
      return typeof resolveProvider(true)?.[capability] === "function";
    },
    invoke(capability, ...args) {
      return invoke(capability, args, true);
    },
    invokeRegistered(capability, ...args) {
      return invoke(capability, args, false);
    },
    /** 通知系统客户端视觉偏好变化，让系统取消已启动的对应视觉动作。 */
    notifyVisualSettingChanged(feature, enabled) {
      if (typeof feature !== "string" || !feature) return false;
      globalThis.Hooks?.callAll?.("xjzl.viewAdapterVisualSettingChanged", feature, enabled === true);
      return true;
    }
  });
}

/** 调用当前客户端视图的通用能力；无接管时系统继续既有 2D 路径。 */
export function invokeClientView(capability, ...args) {
  const api = globalThis.game?.xjzl?.api?.viewAdapter;
  if (api?.version !== 1 || typeof api.invoke !== "function") return undefined;
  const result = api.invoke(capability, ...args);
  return result?.status === "handled" ? result.value : undefined;
}

/** 查询当前画布是否由客户端视图提供者接管。 */
export function isClientViewActive() {
  const api = globalThis.game?.xjzl?.api?.viewAdapter;
  return api?.version === 1 && api.isActive?.() === true;
}

/** 查询当前激活的客户端视图提供者是否声明了指定能力。 */
export function hasClientViewCapability(capability) {
  const api = globalThis.game?.xjzl?.api?.viewAdapter;
  if (api?.version !== 1) return false;
  if (typeof api.hasCapability === "function") return api.hasCapability(capability) === true;
  return api.isActive?.() === true;
}

/** 在视图关闭后也执行必要的视觉清理。 */
export function invokeRegisteredClientView(capability, ...args) {
  const api = globalThis.game?.xjzl?.api?.viewAdapter;
  if (api?.version !== 1 || typeof api.invokeRegistered !== "function") return undefined;
  const result = api.invokeRegistered(capability, ...args);
  return result?.status === "handled" ? result.value : undefined;
}
