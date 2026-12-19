/**
 * 计数器快捷菜单组件（轻量弹出菜单，限定系统类名，不覆写 Foundry 全局定位）。
 * 供管理窗口行“更多/右键”与角色卡/野兽卡快捷栏“更多/右键”共用。
 */

let activeMenuCleanup = null;

/** 关闭当前打开的计数器上下文菜单（如果有） */
export function closeCounterContextMenu() {
  if (typeof activeMenuCleanup === "function") {
    const cleanup = activeMenuCleanup;
    activeMenuCleanup = null;
    cleanup();
  }
}

/**
 * 在指定坐标或触发元素旁打开计数器菜单。
 * @param {object} options
 * @param {number} [options.x] 屏幕 X 坐标（右键事件 clientX）
 * @param {number} [options.y] 屏幕 Y 坐标（右键事件 clientY）
 * @param {HTMLElement} [options.anchor] 触发按钮（优先紧贴按钮右下角对齐）
 * @param {Array<{label?: string, icon?: string, danger?: boolean, active?: boolean, disabled?: boolean, separator?: boolean, onClick?: function}>} options.items 菜单项
 * @returns {function} 关闭回调
 */
export function openCounterContextMenu({ x, y, anchor = null, items = [] } = {}) {
  closeCounterContextMenu();
  const validItems = items.filter(Boolean);
  if (validItems.length === 0) return () => {};

  const menu = document.createElement("div");
  menu.className = "xjzl-counter-context-menu";
  menu.setAttribute("role", "menu");

  for (const item of validItems) {
    if (item.separator) {
      const sep = document.createElement("div");
      sep.className = "xjzl-counter-menu-separator";
      sep.setAttribute("role", "separator");
      menu.appendChild(sep);
      continue;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "xjzl-counter-menu-item";
    if (item.danger) btn.classList.add("is-danger");
    if (item.active) btn.classList.add("is-active");
    btn.disabled = Boolean(item.disabled);
    btn.setAttribute("role", "menuitem");

    if (item.icon) {
      const iconEl = document.createElement("i");
      iconEl.className = item.icon;
      iconEl.setAttribute("aria-hidden", "true");
      btn.appendChild(iconEl);
    }

    const labelEl = document.createElement("span");
    labelEl.textContent = String(item.label ?? "");
    btn.appendChild(labelEl);

    if (item.active) {
      const checkEl = document.createElement("i");
      checkEl.className = "fas fa-check xjzl-counter-menu-check";
      checkEl.setAttribute("aria-hidden", "true");
      btn.appendChild(checkEl);
    }

    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (btn.disabled) return;
      closeCounterContextMenu();
      item.onClick?.();
    });

    menu.appendChild(btn);
  }

  document.body.appendChild(menu);

  // 先挂载测量真实宽高，再按可视区域方向翻转并钳制，避免边缘裁切
  menu.style.left = "0px";
  menu.style.top = "0px";
  const viewportW = document.documentElement?.clientWidth || window.innerWidth;
  const viewportH = document.documentElement?.clientHeight || window.innerHeight;
  const rect = menu.getBoundingClientRect();
  let left = typeof x === "number" ? x : 0;
  let top = typeof y === "number" ? y : 0;
  if (anchor && typeof anchor.getBoundingClientRect === "function") {
    const aRect = anchor.getBoundingClientRect();
    left = aRect.right - rect.width;
    top = aRect.bottom + 4;
    if (top + rect.height > viewportH - 8 && aRect.top - rect.height - 4 >= 8) {
      top = aRect.top - rect.height - 4;
    }
    if (left < 8) left = aRect.left;
  }
  const maxLeft = Math.max(8, viewportW - rect.width - 8);
  const maxTop = Math.max(8, viewportH - rect.height - 8);
  left = Math.min(Math.max(8, left), maxLeft);
  top = Math.min(Math.max(8, top), maxTop);
  menu.style.left = `${Math.floor(left)}px`;
  menu.style.top = `${Math.floor(top)}px`;

  const onPointerDown = (ev) => {
    if (!menu.contains(ev.target)) closeCounterContextMenu();
  };
  const onKeyDown = (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      closeCounterContextMenu();
    }
  };
  const onResize = () => closeCounterContextMenu();

  // 延迟到当前事件冒泡结束后绑定外部点击关闭，防止刚打开就被同一点击关掉
  const timer = window.setTimeout(() => {
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("contextmenu", onPointerDown, true);
  }, 0);
  document.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("resize", onResize);

  const cleanup = () => {
    window.clearTimeout(timer);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("contextmenu", onPointerDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("resize", onResize);
    menu.remove();
  };
  activeMenuCleanup = cleanup;
  return cleanup;
}
