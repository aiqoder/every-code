import { ref, type Ref } from 'vue'

/**
 * 模型目录（供应商 / 模型）的全局版本号。
 *
 * 设置弹窗挂在侧栏底部，改完供应商或模型后只刷新了弹窗自己的列表；
 * 聊天输入框的模型选择器、定时任务的模型下拉都是启动时拉的一份快照，
 * 不重新拉就会停在旧数据上（新增的自定义模型要等重进页面才出现）。
 *
 * 写入侧（api/llm.ts 的写接口、供应商启用开关）调用 invalidateModelCatalog()，
 * 读取侧 watch 版本号后重拉一次列表。
 */
const revision = ref(0)

/** 目录被改过：通知所有持有快照的地方重新拉取。 */
export function invalidateModelCatalog(): void {
  revision.value += 1
}

/** 只读版本号，供 watch 使用。 */
export function modelCatalogRevision(): Ref<number> {
  return revision
}
