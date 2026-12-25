import { assertNoSyncScriptWrite } from "./utils/sync-script-guard.mjs";

/** socketlib.ready 后可用。业务管理器只引用客户端，避免反向加载处理器注册表。 */
export let xjzlSocket;

/** 安装本系统的通信实例。仅标记为活动 GM 专属的处理器需要纠正副 GM 的本地路由。 */
export function installSocketClient(socket, activeGMHandlers) {
    const asGM = socket.executeAsGM.bind(socket);
    const asUser = socket.executeAsUser.bind(socket);
    socket.executeAsGM = (handler, ...args) => {
        assertNoSyncScriptWrite(`socket.executeAsGM(${String(handler)})`);
        // socketlib 1.1.4 对任意 GM 直接本地执行；副 GM 需要显式投递给当前活动 GM。
        if (activeGMHandlers.has(handler) && game.user?.isGM) {
            const gm = game.users.activeGM;
            if (gm?.id && gm.id !== game.user.id) return asUser(handler, gm.id, ...args);
        }
        return asGM(handler, ...args);
    };
    socket.executeAsUser = (handler, userId, ...args) => {
        assertNoSyncScriptWrite(`socket.executeAsUser(${String(handler)})`);
        return asUser(handler, userId, ...args);
    };
    xjzlSocket = socket;
}
