#pragma once

#include <linux/input.h>
#include <set>
#include <string>

namespace MediaKeys
{
    // BlueZ's AVRCP uinput maps PLAY/PAUSE to PLAYCD/PAUSECD. Also accept
    // the standard media keys, but only on a Bluetooth/AVRCP input device.
    inline const char *command(unsigned int code)
    {
        switch (code)
        {
        case KEY_PLAYPAUSE: return "toggle";
        case KEY_PLAY:
        case KEY_PLAYCD: return "play";
        case KEY_PAUSE:
        case KEY_PAUSECD: return "pause";
        default: return nullptr;
        }
    }

    bool isBluetoothDevice(unsigned int bus, const std::string &name,
                           const std::string &phys);

    class Decoder
    {
    public:
        const char *consume(const input_event &event)
        {
            if (event.type == EV_SYN && event.code == SYN_DROPPED)
            {
                held_.clear();
                dropped_ = true;
                return nullptr;
            }
            if (dropped_)
            {
                if (event.type == EV_SYN && event.code == SYN_REPORT) dropped_ = false;
                return nullptr;
            }
            if (event.type != EV_KEY || !command(event.code)) return nullptr;
            if (event.value == 0)
            {
                held_.erase(event.code);
                return nullptr;
            }
            // Repeat (2), release (0), and duplicate presses must not toggle twice.
            if (event.value != 1 || !held_.insert(event.code).second) return nullptr;
            return command(event.code);
        }

    private:
        std::set<unsigned int> held_;
        bool dropped_ = false;
    };
}
