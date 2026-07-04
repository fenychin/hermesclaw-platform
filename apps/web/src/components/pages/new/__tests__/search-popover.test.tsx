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
  it("渲染 2 个一级 mode（搜索/深度研究）。模型委员会/逐步学习临时隐藏", () => {
    render(<Harness />);
    for (const key of ["search", "deep_research"]) {
      expect(screen.getByTestId(`mode-option-${key}`)).toBeInTheDocument();
    }
    // 确认隐藏 mode 不在 DOM
    for (const key of ["model_committee", "step_by_step"]) {
      expect(screen.queryByTestId(`mode-option-${key}`)).not.toBeInTheDocument();
    }
  });

  it("enabled=false 的 mode 不在 dropdown 渲染（SEARCH-P2-#102）", () => {
    render(<Harness />);
    expect(screen.queryByTestId("mode-option-model_committee")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mode-option-step_by_step")).not.toBeInTheDocument();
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

// SEARCH-P2-#100+102：可见 mode（搜索/深度研究）全字面量走通 onChange
//   与 event-contracts SearchFrontendPrimarySchema 的 4 个枚举对齐——但 model_committee/step_by_step 临时隐藏
describe("SearchModeDropdown —— visible mode 全字面量覆盖（SEARCH-P2-#100+102）", () => {
  it.each([
    "search",
    "deep_research",
  ] as const)("点击 %s → onChange.primary === 该字面量", (primary) => {
    const onChange = vi.fn();
    const onClose = vi.fn();
    render(<Harness onChange={onChange} onClose={onClose} />);
    fireEvent.click(screen.getByTestId(`mode-option-${primary}`));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ primary }),
    );
    expect(onClose).toHaveBeenCalled();
  });
});
