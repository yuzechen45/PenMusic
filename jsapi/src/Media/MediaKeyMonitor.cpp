#include "Media/MediaKeyMonitor.hpp"
#include "Media/MediaKeys.hpp"

#include <algorithm>
#include <cerrno>
#include <chrono>
#include <cctype>
#include <cstring>
#include <dirent.h>
#include <fcntl.h>
#include <map>
#include <poll.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <unistd.h>

namespace
{
    constexpr int POLL_MS = 250;
    constexpr int RESCAN_MS = 2000;
    constexpr unsigned int MAX_DEVICES = 16;

    bool bitSet(const unsigned char *bits, unsigned int bit)
    {
        return (bits[bit / 8] & (1u << (bit % 8))) != 0;
    }

    std::string lower(std::string value)
    {
        std::transform(value.begin(), value.end(), value.begin(),
                       [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
        return value;
    }

    struct Device
    {
        int fd = -1;
        ino_t inode = 0;
        std::string name;
        MediaKeys::Decoder decoder;
    };

    bool eventNode(const char *name)
    {
        if (std::strncmp(name, "event", 5) != 0 || !name[5]) return false;
        for (const char *p = name + 5; *p; ++p)
            if (*p < '0' || *p > '9') return false;
        return true;
    }

    bool eligible(int fd, std::string &name)
    {
        input_id id{};
        char deviceName[256]{};
        char phys[256]{};
        if (ioctl(fd, EVIOCGID, &id) < 0) return false;
        ioctl(fd, EVIOCGNAME(sizeof(deviceName) - 1), deviceName);
        ioctl(fd, EVIOCGPHYS(sizeof(phys) - 1), phys);
        name = deviceName;
        if (!MediaKeys::isBluetoothDevice(id.bustype, name, phys)) return false;
        unsigned char keys[(KEY_MAX / 8) + 1]{};
        if (ioctl(fd, EVIOCGBIT(EV_KEY, sizeof(keys)), keys) < 0) return false;
        for (unsigned int code = 0; code <= KEY_MAX; ++code)
            if (MediaKeys::command(code) && bitSet(keys, code)) return true;
        return false;
    }
}

bool MediaKeys::isBluetoothDevice(unsigned int bus, const std::string &name,
                                 const std::string &phys)
{
    if (bus == BUS_BLUETOOTH) return true;
    const std::string text = lower(name + " " + phys);
    return text.find("avrcp") != std::string::npos ||
           text.find("bluetooth") != std::string::npos ||
           text.find("bluez") != std::string::npos;
}

MediaKeyMonitor::~MediaKeyMonitor() { stop(); }

bool MediaKeyMonitor::start(Callback callback)
{
    std::lock_guard<std::mutex> lifecycle(lifecycleMutex_);
    if (thread_.joinable()) return true;
    stopping_ = false;
    {
        std::lock_guard<std::mutex> lock(statusMutex_);
        status_ = MediaKeyStatus{};
        status_.running = true;
    }
    try
    {
        thread_ = std::thread(&MediaKeyMonitor::run, this, std::move(callback));
        return true;
    }
    catch (const std::exception &e)
    {
        stopping_ = true;
        std::lock_guard<std::mutex> lock(statusMutex_);
        status_.running = false;
        status_.error = e.what();
        return false;
    }
}

void MediaKeyMonitor::stop()
{
    std::lock_guard<std::mutex> lifecycle(lifecycleMutex_);
    stopping_ = true;
    if (thread_.joinable()) thread_.join();
    std::lock_guard<std::mutex> lock(statusMutex_);
    status_.running = false;
    status_.devices = 0;
    status_.names.clear();
}

MediaKeyStatus MediaKeyMonitor::status() const
{
    std::lock_guard<std::mutex> lock(statusMutex_);
    return status_;
}

void MediaKeyMonitor::run(Callback callback)
{
    std::map<std::string, Device> devices;
    auto nextScan = std::chrono::steady_clock::now();
    while (!stopping_)
    {
        const auto now = std::chrono::steady_clock::now();
        if (now >= nextScan)
        {
            nextScan = now + std::chrono::milliseconds(RESCAN_MS);
            // Handle unplug/reuse of eventN, not just newly created node names.
            for (auto it = devices.begin(); it != devices.end();)
            {
                struct stat st{};
                if (stat(it->first.c_str(), &st) != 0 || st.st_ino != it->second.inode)
                {
                    close(it->second.fd);
                    it = devices.erase(it);
                }
                else ++it;
            }
            int denied = 0;
            std::string error;
            DIR *dir = opendir("/dev/input");
            if (!dir) error = std::string("/dev/input: ") + std::strerror(errno);
            else
            {
                while (dirent *entry = readdir(dir))
                {
                    if (!eventNode(entry->d_name)) continue;
                    const std::string path = std::string("/dev/input/") + entry->d_name;
                    if (devices.count(path) || devices.size() >= MAX_DEVICES) continue;
                    const int fd = open(path.c_str(), O_RDONLY | O_NONBLOCK | O_CLOEXEC);
                    if (fd < 0)
                    {
                        if (errno == EACCES || errno == EPERM) ++denied;
                        continue;
                    }
                    Device device;
                    struct stat st{};
                    if (!eligible(fd, device.name) || fstat(fd, &st) != 0)
                    {
                        close(fd);
                        continue;
                    }
                    device.fd = fd;
                    device.inode = st.st_ino;
                    devices.emplace(path, std::move(device));
                }
                closedir(dir);
            }
            if (denied && error.empty()) error = "Permission denied reading /dev/input/event*";
            std::lock_guard<std::mutex> lock(statusMutex_);
            status_.denied = denied;
            status_.error = error;
        }

        std::vector<pollfd> fds;
        std::vector<std::string> paths;
        std::vector<std::string> names;
        for (const auto &item : devices)
        {
            fds.push_back({item.second.fd, POLLIN, 0});
            paths.push_back(item.first);
            names.push_back(item.second.name);
        }
        {
            std::lock_guard<std::mutex> lock(statusMutex_);
            status_.devices = static_cast<int>(devices.size());
            status_.names = names;
        }
        const int result = poll(fds.data(), fds.size(), POLL_MS);
        if (result <= 0) continue;
        for (size_t i = 0; i < fds.size() && !stopping_; ++i)
        {
            auto it = devices.find(paths[i]);
            if (it == devices.end()) continue;
            bool remove = (fds[i].revents & (POLLERR | POLLHUP | POLLNVAL)) != 0;
            if (!remove && (fds[i].revents & POLLIN))
            {
                input_event events[16];
                const ssize_t count = read(it->second.fd, events, sizeof(events));
                if (count == 0 || (count < 0 && errno != EAGAIN && errno != EINTR)) remove = true;
                else if (count > 0)
                {
                    for (size_t at = 0; at < static_cast<size_t>(count) / sizeof(input_event) && !stopping_; ++at)
                    {
                        const char *command = it->second.decoder.consume(events[at]);
                        if (!command) continue;
                        const MediaKeyEvent event{command, it->second.name, events[at].code};
                        {
                            std::lock_guard<std::mutex> lock(statusMutex_);
                            ++status_.events;
                            status_.lastCommand = event.command;
                            status_.lastDevice = event.device;
                        }
                        // No JS calls on this thread; the bridge queues to its JS handler.
                        try { if (callback) callback(event); } catch (...) { /* keep monitor alive */ }
                    }
                }
            }
            if (remove)
            {
                close(it->second.fd);
                devices.erase(it);
            }
        }
    }
    for (const auto &item : devices) close(item.second.fd);
}
