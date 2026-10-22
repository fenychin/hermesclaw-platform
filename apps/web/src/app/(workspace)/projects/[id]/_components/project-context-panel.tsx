"use client";

import { useState, useRef, useEffect } from "react";
import { useParams } from "next/navigation";
import {
  File,
  Plus,
  Trash2,
  Settings,
  Globe,
  Sparkles,
  Zap,
  CheckCircle,
  Pencil,
  Loader2,
  Upload,
  Plug,
  ExternalLink,
} from "lucide-react";
import { cn, formatFileSize } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ProjectChannelBindingPanel } from "./project-channel-binding-panel";
import { useProjectContext } from "@/hooks/use-project-context";
import { fetchWithWorkspace } from "@/lib/api-client";

interface ProjectContextPanelProps {
  className?: string;
}

/**
 * 深度盘问模式（Grill-Me Mode）项目指令模板。
 * 灵感来源：mattpocock/skills `grill-me` + 本地 `grilling` skill。
 * 用户在项目指令编辑器中点击「插入深度盘问模板」按钮即可一键填充。
 * 仅对当前项目生效，作为项目级常驻激活的 grilling 行为指导。
 */
const GRILL_ME_INSTRUCTION_TEMPLATE = `# 本项目启用深度盘问模式（Grill-Me Mode）

## 触发条件（本项目内以下需求必须先盘问，禁止直接出方案）
- 方案策略制定 / 客户开发信起草 / 商务谈判方案
- 风险评估与决策 / 金额 > 10000 USD 的任何决策

## 盘问规则
1. 每次只问 1 个问题，等用户回答后再问下一个
2. 决策树遍历顺序：业务目标 → 约束条件 → 可选方案（≥2-3 个）→ 风险与回滚 → 执行步骤
3. 每个问题必须给出推荐答案，用户可采纳 / 调整 / 拒绝
4. 事实类问题（客户画像 / 历史订单）自行检索项目文件与知识库，不问用户
5. 决策类问题必须问用户，不得擅自代决
6. 达成共识后再输出最终方案

## 显式触发词
当我说 "grill me" / "盘我" / "帮我审视" 时，进入完整 grilling 模式。
`;

export function ProjectContextPanel({ className }: ProjectContextPanelProps) {
  const params = useParams<{ id?: string }>();
  const projectId = params?.id || "default";

  const {
    context,
    loading,
    error,
    reload,
    updateInstruction,
    addFile,
    removeFile,
    addSkill,
    removeSkill,
    addConnection,
    removeConnection,
  } = useProjectContext(projectId);

  const { instruction, files, skills, connections } = context;

  // 控制各组件的输入展开状态
  const [activeInput, setActiveInput] = useState<"file" | "skill" | "connection" | null>(null);

  // 系统指令状态
  const [localInstructions, setLocalInstructions] = useState(instruction?.content ?? "");
  const [savingInstruction, setSavingInstruction] = useState(false);
  const instructionsChanged = localInstructions !== (instruction?.content ?? "");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 同步后端数据到本地输入框
  useEffect(() => {
    setLocalInstructions(instruction?.content ?? "");
  }, [instruction?.content]);

  // 输入临时数据
  const [tempConnTitle, setTempConnTitle] = useState("");
  const [tempConnUrl, setTempConnUrl] = useState("");

  // 文件上传状态
  const [uploadingFile, setUploadingFile] = useState(false);

  // 技能选择器状态
  const [showSkillPicker, setShowSkillPicker] = useState(false);
  const [availableSkills, setAvailableSkills] = useState<{ id: string; name: string; description: string }[]>([]);
  const [loadingSkills, setLoadingSkills] = useState(false);

  // 连接器选择器状态
  const [showConnectorPicker, setShowConnectorPicker] = useState(false);
  const [availableConnectors, setAvailableConnectors] = useState<{ id: string; name: string; description: string | null }[]>([]);
  const [loadingConnectors, setLoadingConnectors] = useState(false);

  // 加载可用技能列表
  const loadAvailableSkills = async () => {
    setLoadingSkills(true);
    try {
      const res = await fetchWithWorkspace("/api/skills?page=1&pageSize=50");
      const json = await res.json();
      if (json.success && json.data?.skills) {
        const boundSkillIds = new Set(skills.map((s) => s.skillId || s.id));
        const filtered = json.data.skills.filter((s: { id: string }) => !boundSkillIds.has(s.id));
        setAvailableSkills(filtered);
      }
    } catch {
      // ignore
    } finally {
      setLoadingSkills(false);
    }
  };

  // 加载可用连接器列表
  const loadAvailableConnectors = async () => {
    setLoadingConnectors(true);
    try {
      const res = await fetchWithWorkspace("/api/connectors");
      const json = await res.json();
      if (json.success && json.data?.connectors) {
        // 项目连接（ProjectConnection）是网站连接，与系统连接器（Connector）是独立概念
        // 因此无需过滤，直接显示所有可用连接器
        setAvailableConnectors(json.data.connectors);
      }
    } catch {
      // ignore
    } finally {
      setLoadingConnectors(false);
    }
  };

  // ---- 从连接器列表选择绑定 ----
  const handleAddConnectorFromPicker = async (connectorId: string) => {
    const connector = availableConnectors.find((c) => c.id === connectorId);
    if (!connector) return;
    const ok = await addConnection({
      title: connector.name,
      url: "https://",
      connectorId,
    });
    if (ok) {
      setShowConnectorPicker(false);
      setActiveInput(null);
    }
  };

  // ---- 保存系统指令 ----
  const handleSaveInstructions = async () => {
    setSavingInstruction(true);
    const ok = await updateInstruction(localInstructions);
    setSavingInstruction(false);
    if (!ok) {
      // 回滚
      setLocalInstructions(instruction?.content ?? "");
    }
  };

  const focusInstructions = () => {
    textareaRef.current?.focus();
  };

  // ---- 插入深度盘问模式模板（Grill-Me Mode）----
  // 在 textarea 当前光标位置插入模板，若已有内容则在末尾追加（保留原有指令）
  const handleInsertGrillMeTemplate = () => {
    const textarea = textareaRef.current;
    if (!textarea) {
      // 无 textarea 引用时，直接追加到末尾
      setLocalInstructions((prev) =>
        prev.trim() ? `${prev}\n\n${GRILL_ME_INSTRUCTION_TEMPLATE}` : GRILL_ME_INSTRUCTION_TEMPLATE,
      );
      return;
    }
    const { selectionStart, selectionEnd, value } = textarea;
    const insertText = value.trim()
      ? `\n\n${GRILL_ME_INSTRUCTION_TEMPLATE}`
      : GRILL_ME_INSTRUCTION_TEMPLATE;
    const newValue =
      value.slice(0, selectionStart) + insertText + value.slice(selectionEnd);
    setLocalInstructions(newValue);
    // 光标移到插入内容末尾
    requestAnimationFrame(() => {
      textarea.focus();
      const newCursor = selectionStart + insertText.length;
      textarea.setSelectionRange(newCursor, newCursor);
    });
  };

  // ---- 真实文件上传 ----
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingFile(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("projectId", projectId);
      const uploadRes = await fetchWithWorkspace("/api/files/upload", { method: "POST", body: formData });
      const uploadJson = await uploadRes.json();
      if (!uploadRes.ok || !uploadJson.success) {
        alert(uploadJson.error || "文件上传失败");
        return;
      }
      // uploadFile 已通过 relatedProjectId 关联到项目，无需再调用 addFile
      // 重新加载上下文以获取最新文件列表（含 parseContent）
      await reload();
      setActiveInput(null);
    } catch {
      alert("文件上传失败");
    } finally {
      setUploadingFile(false);
      e.target.value = "";
    }
  };

  // ---- 增加技能（从已有技能列表选择） ----
  const handleAddSkillFromPicker = async (skillId: string) => {
    const ok = await addSkill(skillId);
    if (ok) {
      setShowSkillPicker(false);
      setActiveInput(null);
    }
  };

  // ---- 增加连接 ----
  const handleAddConnection = async () => {
    if (!tempConnTitle.trim()) return;
    const url = tempConnUrl.trim() || "https://example.com";
    const formattedUrl = url.startsWith("http") ? url : `https://${url}`;
    const ok = await addConnection({
      title: tempConnTitle.trim(),
      url: formattedUrl,
    });
    if (ok) {
      setTempConnTitle("");
      setTempConnUrl("");
      setActiveInput(null);
    }
  };

  if (loading) {
    return (
      <div className={cn("flex items-center justify-center h-full bg-sidebar border-l border-border", className)}>
        <Loader2 className="size-5 text-muted-foreground animate-spin" />
      </div>
    );
  }

  return (
    <div key={projectId} className={cn("flex flex-col h-full bg-sidebar border-l border-border select-none divide-y divide-border overflow-y-auto", className)}>
      {/* 顶部配置标题 */}
      <div className="flex items-center justify-between px-4 py-3 shrink-0 bg-sidebar-accent/30">
        <span className="text-foreground text-xs font-semibold tracking-wider uppercase flex items-center gap-1.5">
          <Settings className="size-3.5 text-primary" />
          项目配置与上下文
        </span>
        <span className="text-hint text-[10px]">ORRIX 实时生效</span>
      </div>

      {error && (
        <div className="px-4 py-2 bg-destructive/10 text-destructive text-xs">
          加载失败：{error}
          <button onClick={reload} className="ml-2 underline">重试</button>
        </div>
      )}

      {/* 板块1：指令 */}
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-foreground text-xs font-medium flex items-center gap-1.5">
            <Sparkles className="size-3.5 text-primary" />
            项目指令
          </h4>
          <div className="flex items-center gap-2">
            <button
              onClick={handleInsertGrillMeTemplate}
              className="text-brand-blue hover:text-brand-blue/80 text-xs flex items-center gap-0.5"
              title="插入深度盘问模式（Grill-Me）模板 — 让本项目所有方案类问题先经过逐个问题访谈再出方案"
            >
              <Zap className="size-3" />
              插入盘问模板
            </button>
            <button
              onClick={focusInstructions}
              className="text-primary hover:text-primary/80 text-xs flex items-center gap-0.5"
              title="聚焦编辑"
            >
              <Pencil className="size-3" />
              编辑指令
            </button>
          </div>
        </div>

        <div className="space-y-2">
          <textarea
            ref={textareaRef}
            value={localInstructions}
            onChange={(e) => setLocalInstructions(e.target.value)}
            placeholder="输入此项目的最高规则提示词 prompt，仅服务于当前项目..."
            rows={4}
            className="w-full text-[11px] leading-relaxed bg-card border border-border/80 rounded-lg p-2.5 text-foreground outline-none resize-none placeholder:text-hint focus:border-primary transition-all"
          />
          {instructionsChanged && (
            <div className="flex justify-end gap-1.5">
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setLocalInstructions(instruction?.content ?? "")}
                className="text-xs text-muted-foreground hover:bg-accent"
              >
                取消
              </Button>
              <Button
                size="xs"
                onClick={handleSaveInstructions}
                disabled={savingInstruction}
                className="bg-primary hover:bg-primary/95 text-primary-foreground text-xs px-2.5 rounded-md"
              >
                {savingInstruction ? "保存中..." : "保存"}
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* 板块2：文件 */}
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-foreground text-xs font-medium flex items-center gap-1.5">
            <File className="size-3.5 text-brand-blue" />
            项目文件
          </h4>
          <button
            onClick={() => setActiveInput(activeInput === "file" ? null : "file")}
            className="text-brand-blue hover:text-brand-blue/80 text-xs flex items-center gap-0.5"
          >
            <Plus className="size-3" />
            添加文件
          </button>
        </div>

        {activeInput === "file" && (
          <div className="bg-card border border-border/80 rounded-lg p-2.5 space-y-2">
            <label className="flex items-center gap-2 px-3 py-2 border border-dashed border-border rounded-lg cursor-pointer hover:bg-accent/50 transition-colors">
              <Upload className="size-4 text-brand-blue" />
              <span className="text-xs text-foreground">
                {uploadingFile ? "上传中..." : "点击选择文件上传"}
              </span>
              <input
                type="file"
                className="hidden"
                onChange={handleFileUpload}
                disabled={uploadingFile}
              />
            </label>
            <div className="flex justify-end gap-1.5">
              <Button size="xs" variant="ghost" onClick={() => setActiveInput(null)}>
                取消
              </Button>
            </div>
          </div>
        )}

        <div className="space-y-1.5 max-h-[140px] overflow-y-auto pr-1">
          {files.map((file) => (
            <div
              key={file.id}
              className="bg-card/20 hover:bg-card border border-border/40 rounded-lg px-2.5 py-2 flex items-center justify-between group"
            >
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                <File className="size-3.5 text-hint shrink-0" />
                <span className="text-foreground text-[11px] truncate font-medium max-w-[90px]" title={file.name}>
                  {file.name}
                </span>
                <span className="text-hint text-[9px] shrink-0 font-light">
                  ({formatFileSize(file.size)})
                </span>
                {/* Fix 1: 文件解析状态徽标 — 让用户明确知道哪些文件内容可被 AI 使用 */}
                {file.parseStatus === "parsed" ? (
                  <span className="text-[8px] px-1 py-0.5 rounded bg-success/10 text-success border border-success/20 shrink-0 leading-tight" title="文本已提取，AI 可读取文件内容">
                    已解析
                  </span>
                ) : file.parseStatus === "failed" ? (
                  <span className="text-[8px] px-1 py-0.5 rounded bg-warning/10 text-warning border border-warning/20 shrink-0 leading-tight" title="文本提取失败，AI 无法读取此文件内容。请检查文件格式后重新上传">
                    解析失败
                  </span>
                ) : file.parseStatus === "parsing" ? (
                  <span className="text-[8px] px-1 py-0.5 rounded bg-info/10 text-info border border-info/20 shrink-0 leading-tight" title="正在提取文本中…">
                    解析中
                  </span>
                ) : (
                  <span className="text-[8px] px-1 py-0.5 rounded bg-muted/20 text-muted-foreground border border-border/20 shrink-0 leading-tight" title="未提取文本，AI 仅能引用文件名，无法读取内容">
                    未解析
                  </span>
                )}
              </div>
              <button
                onClick={() => removeFile(file.id)}
                className="opacity-0 group-hover:opacity-100 hover:text-danger text-hint transition-opacity shrink-0 ml-1"
              >
                <Trash2 className="size-3" />
              </button>
            </div>
          ))}
          {files.length === 0 && (
            <p className="text-hint text-[11px] py-1">暂无文件。上传 PDF/Word/Excel 后系统会自动提取文本供 AI 分析使用。</p>
          )}
        </div>
      </div>

      {/* 板块3：技能 */}
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-foreground text-xs font-medium flex items-center gap-1.5">
            <Zap className="size-3.5 text-success" />
            绑定技能
          </h4>
          <button
            onClick={() => {
              if (activeInput === "skill") {
                setActiveInput(null);
                setShowSkillPicker(false);
              } else {
                setActiveInput("skill");
                setShowSkillPicker(true);
                loadAvailableSkills();
              }
            }}
            className="text-success hover:text-success/80 text-xs flex items-center gap-0.5"
          >
            <Plus className="size-3" />
            添加技能
          </button>
        </div>

        {activeInput === "skill" && showSkillPicker && (
          <div className="bg-card border border-border/80 rounded-lg p-2.5 space-y-2 max-h-[200px] overflow-y-auto">
            {loadingSkills ? (
              <p className="text-hint text-[11px]">加载中...</p>
            ) : availableSkills.length === 0 ? (
              <div className="space-y-1.5">
                <p className="text-hint text-[11px]">没有可绑定的技能</p>
                <a
                  href="/brain/skills"
                  target="_blank"
                  rel="noreferrer"
                  className="text-success text-[10px] hover:underline flex items-center gap-1"
                >
                  <ExternalLink className="size-2.5" /> 前往智慧大脑创建技能
                </a>
              </div>
            ) : (
              availableSkills.map((skill) => (
                <button
                  key={skill.id}
                  onClick={() => handleAddSkillFromPicker(skill.id)}
                  className="w-full text-left px-2 py-1.5 hover:bg-accent rounded text-xs group"
                >
                  <span className="text-foreground font-medium">{skill.name}</span>
                  {skill.description && (
                    <span className="text-hint text-[10px] block truncate">{skill.description}</span>
                  )}
                </button>
              ))
            )}
            <button
              onClick={() => {
                setShowSkillPicker(false);
                setActiveInput(null);
              }}
              className="text-hint text-[10px] hover:text-foreground"
            >
              ← 取消
            </button>
          </div>
        )}

        <div className="space-y-1.5 max-h-[140px] overflow-y-auto pr-1">
          {skills.map((skill) => (
            <div
              key={skill.id}
              className="bg-card/20 hover:bg-card border border-border/40 rounded-lg p-2 flex items-start justify-between group"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <CheckCircle className="size-3 text-success shrink-0" />
                  <span className="text-foreground text-[11px] font-medium truncate">
                    {skill.name}
                  </span>
                </div>
                {skill.description && (
                  <p className="text-hint text-[9px] mt-0.5 pl-4 line-clamp-1" title={skill.description}>
                    {skill.description}
                  </p>
                )}
              </div>
              <button
                onClick={() => removeSkill(skill.id)}
                className="opacity-0 group-hover:opacity-100 hover:text-danger text-hint transition-opacity shrink-0 ml-1 mt-0.5"
              >
                <Trash2 className="size-3" />
              </button>
            </div>
          ))}
          {skills.length === 0 && (
            <p className="text-hint text-[11px] py-1">未启用技能。智能体将无法调用特定的业务脚本。</p>
          )}
        </div>
      </div>

      {/* 板块4：链接 */}
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-foreground text-xs font-medium flex items-center gap-1.5">
            <Globe className="size-3.5 text-warning" />
            优先链接
          </h4>
          <button
            onClick={() => {
              if (activeInput === "connection") {
                setActiveInput(null);
                setShowConnectorPicker(false);
              } else {
                setActiveInput("connection");
                setShowConnectorPicker(true);
                loadAvailableConnectors();
              }
            }}
            className="text-warning hover:text-warning/80 text-xs flex items-center gap-0.5"
          >
            <Plus className="size-3" />
            添加链接
          </button>
        </div>

        {activeInput === "connection" && showConnectorPicker && (
          <div className="bg-card border border-border/80 rounded-lg p-2.5 space-y-2 max-h-[200px] overflow-y-auto">
            {loadingConnectors ? (
              <p className="text-hint text-[11px]">加载中...</p>
            ) : availableConnectors.length === 0 ? (
              <div className="space-y-1.5">
                <p className="text-hint text-[11px]">没有可绑定的连接器</p>
                <a
                  href="/brain/connectors"
                  target="_blank"
                  rel="noreferrer"
                  className="text-warning text-[10px] hover:underline flex items-center gap-1"
                >
                  <ExternalLink className="size-2.5" /> 前往智慧大脑创建连接器
                </a>
              </div>
            ) : (
              availableConnectors.map((connector) => (
                <button
                  key={connector.id}
                  onClick={() => handleAddConnectorFromPicker(connector.id)}
                  className="w-full text-left px-2 py-1.5 hover:bg-accent rounded text-xs group"
                >
                  <span className="text-foreground font-medium">{connector.name}</span>
                  {connector.description && (
                    <span className="text-hint text-[10px] block truncate">{connector.description}</span>
                  )}
                </button>
              ))
            )}
            <button
              onClick={() => {
                setShowConnectorPicker(false);
                setActiveInput(null);
              }}
              className="text-hint text-[10px] hover:text-foreground"
            >
              ← 取消
            </button>
          </div>
        )}

        {activeInput === "connection" && !showConnectorPicker && (
          <div className="bg-card border border-border/80 rounded-lg p-2.5 space-y-2">
            <input
              type="text"
              value={tempConnTitle}
              onChange={(e) => setTempConnTitle(e.target.value)}
              placeholder="链接名称（如：公开数据官网）..."
              className="w-full text-xs bg-transparent border-0 border-b border-border text-foreground pb-1 outline-none placeholder:text-hint mb-1"
            />
            <input
              type="text"
              value={tempConnUrl}
              onChange={(e) => setTempConnUrl(e.target.value)}
              placeholder="URL 网址（如：https://...）..."
              className="w-full text-xs bg-transparent border-0 border-b border-border text-foreground pb-1 outline-none placeholder:text-hint"
            />
            <div className="flex justify-end gap-1.5">
              <Button size="xs" variant="ghost" onClick={() => setActiveInput(null)}>
                取消
              </Button>
              <Button size="xs" className="bg-warning text-warning-foreground" onClick={handleAddConnection}>
                链接
              </Button>
            </div>
          </div>
        )}

        <div className="space-y-1.5 max-h-[140px] overflow-y-auto pr-1">
          {connections.map((conn) => (
            <div
              key={conn.id}
              className="bg-card/20 hover:bg-card border border-border/40 rounded-lg p-2 flex items-center justify-between group"
            >
              <div className="min-w-0 flex-1">
                <a
                  href={conn.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-foreground text-[11px] font-medium truncate flex items-center gap-1.5 hover:text-warning transition-colors"
                >
                  <Globe className="size-3 text-hint shrink-0" />
                  <span className="truncate">{conn.title}</span>
                </a>
              </div>
              <button
                onClick={() => removeConnection(conn.id)}
                className="opacity-0 group-hover:opacity-100 hover:text-danger text-hint transition-opacity shrink-0 ml-1"
              >
                <Trash2 className="size-3" />
              </button>
            </div>
          ))}
          {connections.length === 0 && (
            <p className="text-hint text-[11px] py-1">暂无外部数据源连接。</p>
          )}
        </div>
      </div>

      {/* 板块5：智能客服渠道绑定（2026-10-18 M3 —— WhatsApp/飞书客户消息直路由进项目） */}
      <div className="p-4 pt-0">
        <ProjectChannelBindingPanel />
      </div>
    </div>
  );
}
