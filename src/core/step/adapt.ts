import type { ImportResult } from '../scene';
import type { ImportResult as StepResult } from './types';

const int = (n: number) => Math.round(n).toLocaleString('zh-CN');
const names = (parts: string[]) => `${parts.slice(0, 3).map((n) => `「${n}」`).join('、')}${parts.length > 3 ? ' 等' : ''}`;

/** The STEP/IGES/BREP importer's result in the common scene format (geometry is in mm and already placed). */
export function fromStep(r: StepResult): ImportResult {
  const s = r.stats;
  const details: [string, string][] = [];
  const notices: string[] = [];
  const warnings: string[] = [];
  if (s.format === 'step') {
    details.push(['装配层级', s.hierarchy === 'step' ? '按 STEP 产品结构还原' : s.hierarchy === 'partial' ? '部分还原' : 'OpenCascade 简化结构']);
    if (s.hierarchy !== 'step') {
      notices.push(
        `${s.hierarchy === 'partial' ? '部分子装配无法还原层级，' : '未能还原完整装配层级，'}这些部分按 OpenCascade 的简化结构显示（不影响几何与测量）。`,
      );
    }
  }
  const split = s.split;
  if (split) {
    details.push(['解析方式', `按零件逐个解析（${int(split.parts)} 种零件，${int(split.instances)} 个实例）`]);
    if (split.failed.length) {
      notices.push(`${int(split.failed.length)} 个零件未能生成网格，未显示：${split.failed.join('、')}`);
      warnings.push(`有 ${split.failed.length} 个零件未能生成网格，未显示：${names(split.failed)}`);
    }
    if (split.incomplete.length) {
      notices.push(`${int(split.incomplete.length)} 个零件有部分面无法生成网格（文件中这些面的几何有误），显示不完整：${split.incomplete.join('、')}`);
      warnings.push(`有 ${split.incomplete.length} 个零件有部分面无法生成网格（文件中这些面的几何有误），显示不完整：${names(split.incomplete)}`);
    }
    if (split.unplaced) notices.push(`${int(split.unplaced)} 个实例缺少位置信息，显示在所属装配的原点。`);
  }
  return {
    root: r.root,
    meshes: r.meshes,
    mm: 1,
    stats: { format: s.format, triangles: s.triangles, meshCount: s.meshCount, parseMs: s.parseMs, postMs: s.postMs, details, notices },
    warnings,
  };
}
