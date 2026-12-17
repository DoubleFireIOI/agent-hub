// Build the task package passed to Codex / DSH execution agents.
import path from 'node:path';

export function buildTaskPrompt({
  runId,
  plan = '',
  instruction = '',
  workspace,
  runDir,
  shared,
  knowledgeIndex,
  inputFiles = [],
  inputDirs = [],
  executor,
  model,
  resumeNote = '',
}) {
  const lines = [];
  lines.push('# Agent Bridge — 执行任务');
  lines.push('');
  lines.push(`- run_id: ${runId}`);
  lines.push(`- 执行器: ${executor} (${model || 'auto'})`);
  lines.push(`- 工作目录: ${workspace}`);
  lines.push(`- 运行记录目录: ${runDir}`);
  lines.push(`- 共享知识库索引: ${knowledgeIndex}`);
  lines.push(`- 共享根目录: ${shared}`);
  if (inputFiles.length) lines.push(`- 输入文件（已复制到运行目录 inputs/）: ${inputFiles.map((f) => f.copied_to || f.source).join('; ')}`);
  if (inputDirs.length) lines.push(`- 额外可访问目录: ${inputDirs.join('; ')}`);
  lines.push('');
  lines.push('## 你的角色');
  lines.push('你是负责落地的执行代理（execution agent），不是方向决策者。请严格按照下面的“大脑方案”和“执行指令”实现、验证并交付。');
  lines.push('不要调用 agent-bridge 工具或其他代理工具进行递归委派；如果任务确实需要方向调整或超出授权范围，先完成能做的部分并在最终回复中说明阻塞点。');
  lines.push('');
  lines.push('## 大脑方案（Gemini 4 Carbon / NEON 规划）');
  lines.push(plan && plan.trim() ? plan.trim() : '（未提供单独 plan；请以执行指令为准。）');
  lines.push('');
  lines.push('## 执行指令');
  lines.push(instruction && instruction.trim() ? instruction.trim() : '（未提供执行指令。）');
  lines.push('');
  lines.push('## 工作规则');
  lines.push('1. 先阅读共享知识库索引和相关条目（尤其 `agent-bridge`、`shared-knowledge` 技能，如可用），再检查工作目录中的现有文件；尊重已有约定和未提交修改。');
  lines.push('2. 只在工作目录以及明确允许的共享/输入目录内读写；不要修改密钥、凭据或系统配置。不要输出或记录 API key/token。');
  lines.push('3. 按方案实际完成实现/实验/文档产出，并运行可行的验证（测试、构建、脚本检查）。不要只描述而不落地。');
  lines.push('4. 如涉及论文、实验或 MATLAB/Simulink，先查看共享技能与知识库中的领域约定；不确定的假设要显式标注。');
  lines.push('5. 最终回复用简洁的结构化中文（或用户任务语言）：完成内容 / 变更文件 / 验证结果 / 遗留问题。把关键产物写入工作目录，并在回复中给出路径。');
  lines.push('6. 如遇额度耗尽、限流、认证失败或模型不可用：立即停止，不要重试、不要切换模型、不要继续调用工具；把错误报告给上层。bridge 会暂停该模型，用户恢复后再继续。');
  lines.push('7. 不要删除或覆盖用户文件，除非方案明确要求；优先增量修改并保留备份（如需要）。');
  lines.push('');
  if (resumeNote) {
    lines.push('## 续作说明');
    lines.push(resumeNote.trim());
    lines.push('');
  }
  lines.push('## 交付要求');
  lines.push('- 代码/文件修改直接落在工作目录。');
  lines.push('- 实验或分析请给出可复现命令与结果摘要。');
  lines.push('- 最终消息需包含足够信息让规划大脑核验（不要只说“完成了”）。');
  lines.push('');
  return lines.join('\n');
}

export function summarizeFinal(finalText, max = 700) {
  const clean = String(finalText || '')
    .replace(/\r/g, '')
    .replace(/```[\s\S]*?```/g, (m) => (m.length > 300 ? '```…```' : m))
    .trim();
  if (!clean) return '（执行器没有返回最终消息）';
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

export function resultPathFor(runDir) {
  return path.join(runDir, 'result.md');
}
