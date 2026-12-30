"use client";

/** 3D を出せないとき（board-drill-3d §5）。three.js を読み込まない所からも使う */
import { Component, type ReactNode } from "react";

/** 3D の窓の代わりに出す 1 行 */
export function NoViewer({ children }: { children: string }) {
  return (
    <div className="pitchwrap sp3dwrap">
      <div className="pitch sp3dpitch">
        <div className="spplace" role="status">
          <span>{children}</span>
        </div>
      </div>
    </div>
  );
}

interface Guard3DProps {
  /** 3D で見ている物（盤面か、図と場面）。替わったら、もう一度表示してみる */
  of: readonly unknown[];
  /** 表示できなかったときに、代わりに出す物 */
  fallback: ReactNode;
  children: ReactNode;
}

/** 3D の囲い。中の計算や描画が思わぬ所で失敗しても（部品の読み込みに失敗したときも）、アプリの画面ぜんぶは消さない */
export default class Guard3D extends Component<Guard3DProps, { of: readonly unknown[]; failed: boolean }> {
  state = { of: this.props.of, failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  static getDerivedStateFromProps({ of }: Guard3DProps, seen: { of: readonly unknown[] }) {
    return of.some((v, i) => v !== seen.of[i]) ? { of, failed: false } : null;
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
