#!/usr/bin/env bash
#
# 编译私有 jsapi 原生模块 -> ui/libs/libjsapi_langningchen.so
#
# 与 tools/build.sh 的区别：只编译「文件系统模块」所需的最小集合
# （SDK + JSAPI.cpp + Shell/*.cpp），刻意避开 AI / IME / Database：
# 它们依赖 curl、sqlite3，以及需要 iconv 现场生成的 rawdict_data.hpp，
# 会显著降低构建成功率，而我们并不需要这些模块。
#
# 用法：
#   bash tools/build-native.sh                # 自动挑选 jsapi/toolchains 下的工具链
#   bash tools/build-native.sh <g++ 路径>     # 指定交叉编译器
#
# 适用环境：Linux / WSL / GitHub Actions（工具链是 Linux 二进制，Windows 宿主无法直接运行）

set -e

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

JSAPI_DIR="jsapi"
SDK_DIR="$JSAPI_DIR/iot-miniapp-sdk"
ARCH_DIR="${MLP_ARCH:-}"
LIB_NAME="libjsapi_baigei.so"

log() { echo "[native] $*"; }
err() { echo "[native] $*" >&2; }

# ---------- 选择交叉编译器 ----------
# 注意：工具链里的 g++ 通常是符号链接，find 必须同时匹配 -type l，
# 否则在只放了符号链接的目录里会找不到编译器。
CXX="$1"
if [ -z "$CXX" ]; then
    CXX="$(find "$JSAPI_DIR/toolchains" -mindepth 2 -maxdepth 4 \( -type f -o -type l \) -name '*buildroot*g++' 2>/dev/null \
        | grep -v '\.br_real$' | head -n 1 || true)"
fi
if [ -z "$CXX" ] || [ ! -e "$CXX" ]; then
    err "找不到交叉编译器。请先解压 jsapi/toolchains 下的工具链，"
    err "或显式传入路径：bash tools/build-native.sh /path/to/aarch64-...-g++"
    exit 2
fi
log "交叉编译器: $CXX"

# ---------- 由编译器推断目标架构 ----------
# 产物放到 ui/libs/<arch>/ —— miniapp 安装时 PMS 按设备芯片架构解压对应目录，
# 见官方文档「编译不同arch架构下私有库的amr包方案」。
if [ -z "$ARCH_DIR" ]; then
    MACHINE="$("$CXX" -dumpmachine 2>/dev/null || echo unknown)"
    case "$MACHINE" in
        aarch64*) ARCH_DIR="arm64" ;;
        arm*)     ARCH_DIR="arm" ;;
        *)        ARCH_DIR="arm64" ;;
    esac
    log "目标架构: $MACHINE  ->  libs/$ARCH_DIR"
fi

OUT_DIR="ui/libs/$ARCH_DIR"
OUT_FILE="$OUT_DIR/$LIB_NAME"

# ---------- 前置检查 ----------
if [ ! -d "$SDK_DIR" ]; then
    err "缺少 $SDK_DIR（需要先解压 versionInfo 到 jsapi/）"
    exit 2
fi

# ---------- 源文件 ----------
#
# 注意：JSAPI.cpp 里 setModuleExport 调用到的每一个 create* 都必须有对应的 .cpp
# 被编进来。**漏一个不会报错** —— 链接时带了 -Wl,-unresolved-symbols=ignore-all，
# 未定义的符号会被放行，.so 照样产出；到机器上 import 'custom' 时才会在
# module_init 里调到空地址（表现是应用直接崩，和「包没装上」长得一样）。
# Net/JSFetch.cpp 就踩过这个坑：文件写了、JSAPI.cpp 里也引了，但这一行没加，
# 于是 Fetch 模块其实从没进过包。所以末尾加了符号自检（见后）。
SOURCES=""
SOURCES="$SOURCES $(find "$SDK_DIR/src" -name '*.cpp' | sort)"
SOURCES="$SOURCES $(find "$JSAPI_DIR/src/Shell" -name '*.cpp' | sort)"
SOURCES="$SOURCES $(find "$JSAPI_DIR/src/Media" -name '*.cpp' | sort)"
SOURCES="$SOURCES $(find "$JSAPI_DIR/src/Net" -name '*.cpp' | sort)"
# 视频内核（自研 GStreamer 模块）：全靠运行时 dlopen 固件的 libgstreamer，
# 交叉工具链的 sysroot 里没有它的头/库，所以这里不需要任何额外 -l。
SOURCES="$SOURCES $(find "$JSAPI_DIR/src/Video" -name '*.cpp' | sort)"
# Fetch.cpp / strUtils.cpp 是 JSFetch 的依赖（libcurl 封装与字符串工具），
# 它们躺在 src 根目录，不在上面任何一个子目录里。
SOURCES="$SOURCES $JSAPI_DIR/src/Fetch.cpp"
SOURCES="$SOURCES $JSAPI_DIR/src/strUtils.cpp"
SOURCES="$SOURCES $JSAPI_DIR/src/JSAPI.cpp"

COUNT=$(echo $SOURCES | wc -w)
log "源文件 $COUNT 个"

mkdir -p "$OUT_DIR"
rm -f "$OUT_FILE"

# ---------- 编译 ----------
log "开始编译 -> $OUT_FILE"

# 额外头文件路径：jsapi/include 里带着 curl / sqlite3（由 versionInfo 提供），
# JSAPI.cpp 会间接 include 到它们；nlohmann 视版本可能位于 lib/ 下。
EXTRA_INCLUDES="-I $JSAPI_DIR/include"
if [ -d "$JSAPI_DIR/lib/nlohmann/include" ]; then
    EXTRA_INCLUDES="$EXTRA_INCLUDES -I $JSAPI_DIR/lib/nlohmann/include"
fi

# shellcheck disable=SC2086
"$CXX" \
    -shared -fPIC -O2 -std=gnu++17 \
    -I "$JSAPI_DIR/src" \
    -I "$SDK_DIR/include" \
    $EXTRA_INCLUDES \
    -o "$OUT_FILE" \
    $SOURCES \
    -lpthread \
    -Wl,-unresolved-symbols=ignore-all

if [ ! -f "$OUT_FILE" ]; then
    err "编译未产出文件"
    exit 1
fi

SIZE=$(stat -c %s "$OUT_FILE" 2>/dev/null || stat -f %z "$OUT_FILE")
log "编译成功: $OUT_FILE（$SIZE 字节）"

# ---------- ELF 架构校验 ----------
if command -v file >/dev/null 2>&1; then
    file "$OUT_FILE"
fi

MACHINE=$(od -An -tx1 -j18 -N2 "$OUT_FILE" | tr -d ' \n')
case "$MACHINE" in
    b700) log "ELF 架构校验: AArch64 ✓" ;;
    2800) log "ELF 架构校验: ARM (armv7) ✓" ;;
    *)    log "ELF 架构机器码: 0x$MACHINE（请确认与目标机型一致）" ;;
esac

# ---------- 符号自检：模块导出必须真的有定义 ----------
#
# 这一段的由来见上面「源文件」的注释：漏编一个 .cpp 时链接不会报错，
# 只有到机器上才会崩。这里把 JSAPI.cpp 里 setModuleExport("X", createY(...))
# 用到的 create* 全抓出来，逐个确认在 .so 里**有定义、且不是未定义引用**。
NM="${CXX%g++}nm"
if [ ! -x "$NM" ]; then
    NM="$(dirname "$CXX")/$(basename "${CXX/g++/nm}")"
fi

if [ -x "$NM" ]; then
    REQUIRED="$(grep -vE '^[[:space:]]*//' "$JSAPI_DIR/src/JSAPI.cpp" \
        | grep -oE 'create[A-Za-z0-9_]+\(env\.get\(\)\)' \
        | sed 's/(env\.get())//' | sort -u)"
    DEFINED="$("$NM" -D --defined-only -C "$OUT_FILE" 2>/dev/null || true)"
    UNDEFINED="$("$NM" -D --undefined-only -C "$OUT_FILE" 2>/dev/null || true)"

    FAILED=0
    for sym in $REQUIRED; do
        if printf '%s\n' "$UNDEFINED" | grep -q " $sym("; then
            err "符号自检失败：$sym 只有声明没有定义（对应的 .cpp 没编进来）"
            FAILED=1
        elif ! printf '%s\n' "$DEFINED" | grep -q " $sym("; then
            err "符号自检失败：$sym 在 .so 里找不到定义"
            FAILED=1
        else
            log "符号自检 OK: $sym"
        fi
    done

    if [ "$FAILED" != "0" ]; then
        err "导出模块不完整 —— 这样的 .so 装到机器上会在 import 'custom' 时崩，"
        err "请检查 tools/build-native.sh 的 SOURCES 是否漏了目录。"
        exit 1
    fi
else
    log "（跳过符号自检：找不到 nm：$NM）"
fi
