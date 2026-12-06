#pragma once

#include <algorithm>
#include <cmath>

namespace VideoGeometry
{
struct Rect
{
    int x;
    int y;
    int w;
    int h;
};

struct View
{
    Rect target;
    int left;
    int right;
    int top;
    int bottom;
};

inline View fit(int areaW, int areaH, int videoW, int videoH, double zoom, double x, double y)
{
    const double scale = std::min(double(areaW) / videoW, double(areaH) / videoH) * zoom;
    const double width = videoW * scale;
    const double height = videoH * scale;
    const double limitX = std::abs(width - areaW) / 2;
    const double limitY = std::abs(height - areaH) / 2;
    const double originX = (areaW - width) / 2 + std::max(-limitX, std::min(limitX, x * areaW));
    const double originY = (areaH - height) / 2 + std::max(-limitY, std::min(limitY, y * areaH));
    const int left = std::max(0, int(std::lround(originX)));
    const int right = std::min(areaW, int(std::lround(originX + width)));
    const int top = std::max(0, int(std::lround(originY)));
    const int bottom = std::min(areaH, int(std::lround(originY + height)));
    // Round crop margins down to even numbers for chroma-subsampled video.
    const auto crop = [scale](double hidden, int size) {
        return std::min(std::max(0, size - 2), std::max(0, int(hidden / scale))) & ~1;
    };
    return {{left, top, std::max(1, right - left), std::max(1, bottom - top)},
            crop(left - originX, videoW), crop(originX + width - right, videoW),
            crop(top - originY, videoH), crop(originY + height - bottom, videoH)};
}

// Map the rectangle to the DRM output after fitting and clipping in Falcon coordinates.
inline Rect outputRect(Rect rect, int width, int height, int rotation, int offsetX, int offsetY)
{
    switch (rotation)
    {
    case 90: return {offsetX + height - rect.y - rect.h, offsetY + rect.x, rect.h, rect.w};
    case 180: return {offsetX + width - rect.x - rect.w, offsetY + height - rect.y - rect.h, rect.w, rect.h};
    case 270: return {offsetX + rect.y, offsetY + width - rect.x - rect.w, rect.h, rect.w};
    default: return {offsetX + rect.x, offsetY + rect.y, rect.w, rect.h};
    }
}
} // namespace VideoGeometry
