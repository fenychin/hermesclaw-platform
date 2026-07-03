// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { useRef, useState } from "react";

import { SearchModeDropdown, type SearchModeValue } from "../search-popover";

afterEach(() => cleanup());

const DEFAULT_VALUE: SearchModeValue = { primary: "search", depth: "standard" };

/**
 * Harness 复刻 command-box 的使用模式：
 * - 触发器（button + ref）由父组件管理
 * - SearchModeDropdown 始终挂载，由父级 onClick 切换 open state
 * - 点击 dropdown 选项 / 外部 / ESC → onChange + onClose
 */
function Harness({
  value = DEFAULT_VALUE,
  onChange = vi.fn(),
  onClose = vi.fn(),
  initiallyOpen = true,
}: {
  value?: SearchModeValue;
  onChange?: (v: SearchModeValue) => void;
  onClose?: () => void;
  initiallyOpen?: boolean;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <div>
      <button
        ref={ref}
        data-testid="anchor"
        onClick={() => setOpen((o) => !o)}
      >
        anchor
      </button>
      {open && (
        <SearchModeDropdown
          value={value}
          onChange={onChange}
          onClose={() => {
            setOpen(false);
            onClose();
          }}
          anchorRef={ref}
        />
      )}
    </div>
  );
}

describe("SearchModeDropdown — 选项", () => {
  it("渲染 4 个一级 mode（搜索/深度研究/模型委员会/逐步学习）", () => {
    render(<Harness />);
    for (const key of ["search", "deep_research", "model_committee", "step_by_step"]) {
      expect(screen.getByTestId(`mode-option-${key}`)).toBeInTheDocument();
    }
  });

  it("模型委员会选项显示 Max 角标", () => {
    render(<Harness />);
    const btn = screen.getByTestId("mode-option-model_committee");
    expect(btn.textContent).toContain("Max");
  });

  it("点击某项触发 onChange + onClose", () => {
    const onChange = vi.fn();
    const onClose = vi.fn();
    render(<Harness onChange={onChange} onClose={onClose} />);
    fireEvent.click(screen.getByTestId("mode-option-deep_research"));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ primary: "deep_research" }),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("当前 primary 在选项中带 ✓ 标记", () => {
    render(<Harness value={{ primary: "deep_research", depth: "standard" }} />);
    const activeBtn = screen.getByTestId("mode-option-deep_research");
    expect(activeBtn.textContent).toContain("✓");
  });
});

describe("SearchModeDropdown — 关闭", () => {
  it("点击外部触发 onClose", () => {
    const onClose = vi.fn();
    render(
      <div>
        <div data-testid="outside">outside</div>
        <Harness onClose={onClose} />
      </div>,
    );
    fireEvent.mouseDown(screen.getByTestId("outside"));
    expect(onClose).toHaveBeenCalled();
  });

  it("点击 anchorRef 触发器不触发 onClose（避免 Globe toggle 与 onClose 抢状态）", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    fireEvent.mouseDown(screen.getByTestId("anchor"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("按 ESC 触发 onClose", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
