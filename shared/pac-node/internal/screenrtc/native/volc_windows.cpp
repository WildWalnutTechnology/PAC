// One PAC v2 session per process. Only already encoded H.264 and opaque
// authenticated input copies cross this boundary. No capture or playback.
#ifdef _WIN32
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wincrypt.h>
#include <fcntl.h>
#include <io.h>
#else
#include <unistd.h>
#endif

#include "bytertc_engine.h"
#include "bytertc_room.h"
#include "json.hpp"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <functional>
#include <limits>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace {
using namespace bytertc;
using Json = nlohmann::json;
using Bytes = std::vector<uint8_t>;
constexpr uint8_t control = 1, video = 2;
constexpr size_t header = 14, maxVideo = 8 << 20, maxControl = 64 << 10;
FILE *output;

uint64_t readBE(const uint8_t *p, int n) {
    uint64_t v = 0;
    while (n--) v = v * 256 + *p++;
    return v;
}

void writeBE(uint8_t *p, uint64_t value, int n) {
    while (n) {
        p[--n] = static_cast<uint8_t>(value);
        value >>= 8;
    }
}

bool readPacket(uint8_t &kind, Bytes &bytes) {
    uint8_t h[5];
    if (std::fread(h, 1, sizeof h, stdin) != sizeof h) return false;
    kind = h[0];
    size_t n = readBE(h + 1, 4);
    if (!n || n > (kind == control ? maxControl : kind == video ? maxVideo : 0)) return false;
    bytes.resize(n);
    return std::fread(bytes.data(), 1, n, stdin) == n;
}

void writePacket(uint8_t kind, const void *data, size_t n) {
    uint8_t h[5] = {kind};
    writeBE(h + 1, n, 4);
    if (std::fwrite(h, 1, sizeof h, output) != sizeof h ||
        std::fwrite(data, 1, n, output) != n || std::fflush(output)) std::_Exit(1);
}

void notify(const Json &message) {
    auto data = message.dump();
    writePacket(control, data.data(), data.size());
}

struct Failure { const char *op; int code; };
void check(const char *op, int code) {
    if (code) throw Failure{op, code};
}

bool valid(const std::string &s, size_t max) {
    return !s.empty() && s.size() <= max && s.find('\0') == std::string::npos;
}

bool annexB(const uint8_t *p, size_t n) {
    return p && n >= 5 && !p[0] && !p[1] && (p[2] == 1 || (!p[2] && p[3] == 1));
}

bool dimensions(int w, int h) {
    return w >= 2 && w <= 4096 && !(w & 1) && h >= 2 && h <= 4096 && !(h & 1);
}

// Never block a callback on a pipe or call the SDK from inside a callback.
// Only the event loop touches the engine, room and stdout. The single stdin
// reader can wait for space. SDK video drops an entire stale group instead.
class Queue {
    std::mutex lock;
    std::condition_variable changed;
    std::deque<std::function<void()>> jobs;
    bool stopped = false;
public:
    size_t pending() {
        std::lock_guard<std::mutex> guard(lock);
        return jobs.size();
    }
    void put(std::function<void()> job, bool reader = false) {
        std::unique_lock<std::mutex> guard(lock);
        if (reader) changed.wait(guard, [&] { return stopped || jobs.size() < 8; });
        if (stopped) return;
        if (jobs.size() >= 32) std::_Exit(3);
        jobs.push_back(std::move(job));
        changed.notify_all();
    }
    void run() {
        for (;;) {
            std::unique_lock<std::mutex> guard(lock);
            changed.wait(guard, [&] { return stopped || !jobs.empty(); });
            if (stopped) return;
            auto job = std::move(jobs.front());
            jobs.pop_front();
            changed.notify_all();
            guard.unlock();
            job();
        }
    }
    void stop() {
        std::lock_guard<std::mutex> guard(lock);
        stopped = true;
        changed.notify_all();
    }
};

class Session final : public IRTCEngineEventHandler, public IRTCRoomEventHandler,
                      public IExternalVideoEncoderEventHandler, public IRemoteEncodedVideoFrameObserver {
    Queue queue;
    IRTCEngine *engine = nullptr;
    IRTCRoom *room = nullptr;
    VideoEncoderConfig encoder{};
    std::string app, roomId, uid, peer, stream;
    bool publisher = false, started = false, paused = false, needsKey = true;
    uint64_t sent = 0, played = 0;
    std::mutex incoming;
    std::atomic<unsigned> generation{0};
    bool recovering = false;

    void onError(int code) override {
        queue.put([code] { throw Failure{"engine", code}; });
    }
    void onWarning(int code) override {
        if (queue.pending() < 16)
            queue.put([code] { notify({{"type", "warning"}, {"code", code}}); });
    }
    void onRoomStateChanged(const char *rid, const char *user, int state, const char *) override {
        if (!rid || roomId != rid || !user || uid != user) return;
        queue.put([this, state] {
            check("room", state);
            notify({{"type", "joined"}});
            if (publisher) check("publish", room->publishStreamVideo(true));
        });
    }
    bool fromPeer(const StreamInfo &info) const {
        return !publisher && info.user_id && peer == info.user_id &&
               info.room_id && roomId == info.room_id;
    }
    void onUserPublishStreamVideo(const char *sid, const StreamInfo &info, bool published) override {
        if (!fromPeer(info) || !sid || !*sid) return;
        queue.put([this, id = std::string(sid), published] {
            if (!published) {
                if (stream == id) {
                    stream.clear();
                    notify({{"type", "unpublished"}});
                }
                return;
            }
            if (!stream.empty() && stream != id) throw Failure{"subscribe", -1};
            stream = id;
            check("decoder", engine->setVideoDecoderConfig(id.c_str(), kVideoDecoderConfigEncode));
            check("subscribe", room->subscribeStreamVideo(id.c_str(), true));
            notify({{"type", "subscribed"}, {"inputV1", true}});
        });
    }
    void onStart(const char *, const StreamInfo &) override {
        queue.put([this] { started = true; notify({{"type", "start"}}); });
    }
    void onStop(const char *, const StreamInfo &) override {
        queue.put([this] { started = false; notify({{"type", "stop"}}); });
    }
    void onActiveVideoLayer(const char *, const StreamInfo &, int32_t index, bool active) override {
        if (index != 0) return;
        queue.put([this, active] {
            if (!active) needsKey = true;
            if (active && paused) notify({{"type", "keyframe"}});
            paused = !active;
        });
    }
    void onRateUpdate(const char *, const StreamInfo &, int32_t index, VideoRateInfo rate) override {
        if (!index && queue.pending() < 16) queue.put([rate] {
            notify({{"type", "rate"}, {"fps", rate.fps}, {"kbps", rate.bitrate_kbps}});
        });
    }
    void onRequestKeyFrame(const char *, const StreamInfo &, int32_t index) override {
        if (!index) queue.put([] { notify({{"type", "keyframe"}}); });
    }

    void sendVideo(const Bytes &packet) {
        const auto *p = packet.data();
        if (!publisher || !started || packet.size() <= header || p[0] != 1 || p[1] > 1 ||
            !annexB(p + header, packet.size() - header)) throw Failure{"format", -1};
        int w = static_cast<int>(readBE(p + 2, 2)), h = static_cast<int>(readBE(p + 4, 2));
        auto ms = readBE(p + 6, 8);
        if (!dimensions(w, h) || !ms || ms > INT64_MAX / 1000 || sent >= INT64_MAX / 1000)
            throw Failure{"format", -2};
        if (paused || (needsKey && !p[1])) return;
        needsKey = false;
        if (encoder.width != w || encoder.height != h) {
            if (!p[1]) throw Failure{"resize", -1};
            encoder.width = w;
            encoder.height = h;
            check("resize", engine->setVideoEncoderConfig(encoder));
        }
        sent = std::max(ms, sent + 1);
        EncodedVideoFrameBuilder b{};
        b.codec_type = kVideoCodecTypeH264;
        b.picture_type = p[1] ? kVideoPictureTypeI : kVideoPictureTypeP;
        b.width = w;
        b.height = h;
        b.timestamp_us = b.timestamp_dts_us = static_cast<int64_t>(sent * 1000);
        b.size = static_cast<int>(packet.size() - header);
        auto data = std::make_unique<uint8_t[]>(b.size);
        b.data = data.get();
        std::memcpy(b.data, p + header, b.size);
        b.memory_deleter = [](uint8_t *data, int, void *) { delete[] data; return 0; };
        auto *frame = buildEncodedVideoFrame(b);
        if (!frame) throw Failure{"frame", -1};
        data.release(); // The SDK calls the deleter after dropping its final reference.
        int result = engine->pushExternalEncodedVideoFrame(0, frame);
        frame->release();
        check("push", result);
    }

    void onRemoteEncodedVideoFrame(const char *sid, const StreamInfo &info,
                                   const IEncodedVideoFrame &frame) override {
        if (!fromPeer(info) || !sid || !*sid) return;
        const int size = frame.dataSize();
        if (frame.codecType() != kVideoCodecTypeH264 || !dimensions(frame.width(), frame.height()) ||
            size <= 0 || static_cast<size_t>(size) > maxVideo - header || !annexB(frame.data(), size)) {
            queue.put([] { throw Failure{"format", -1}; });
            return;
        }
        std::lock_guard<std::mutex> guard(incoming);
        if (queue.pending() >= 12) {
            if (!recovering) {
                recovering = true;
                ++generation;
                queue.put([] { notify({{"type", "video_gap"}}); });
            }
            return;
        }
        bool key = frame.pictureType() == kVideoPictureTypeI;
        if (recovering && !key) return;
        recovering = false;
        Bytes bytes(header + size);
        bytes[0] = 1;
        bytes[1] = key;
        writeBE(bytes.data() + 2, frame.width(), 2);
        writeBE(bytes.data() + 4, frame.height(), 2);
        std::memcpy(bytes.data() + header, frame.data(), size);
        queue.put([this, seq = generation.load(), id = std::string(sid), data = std::move(bytes)]() mutable {
            if (stream != id || seq != generation.load()) return;
            using namespace std::chrono;
            uint64_t ms = duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
            played = std::max(played + 1, ms);
            writeBE(data.data() + 6, played, 8);
            writePacket(video, data.data(), data.size());
        });
    }

    // Only use the callback with a message ID. The reliable PAC original
    // is always sent, including when the SDK drops a speculative copy.
    void onUserBinaryMessageReceived(int64_t, const char *user, const uint8_t *bytes, int size) override {
#ifdef _WIN32
        if (!publisher || !user || peer != user || !bytes || size <= 28 || size > 512 ||
            queue.pending() >= 16) return;
        char encoded[686]{};
        DWORD count = sizeof encoded;
        if (CryptBinaryToStringA(bytes, size, CRYPT_STRING_BASE64 | CRYPT_STRING_NOCRLF, encoded, &count))
            queue.put([data = std::string(encoded)] { notify({{"type", "sealed_input"}, {"packet", data}}); });
#endif
    }

    void command(const Json &msg) {
        const auto kind = msg.at("type").get<std::string>();
        if (kind == "update_token") {
            const auto &token = msg.at("token").get_ref<const std::string &>();
            if (!valid(token, 4096)) throw Failure{"update_token", -1};
            check("update_token", room->updateToken(token.c_str()));
            notify({{"type", "token_updated"}});
            return;
        }
        if (publisher) throw Failure{"command", -1};
        if (kind == "keyframe") {
            if (!stream.empty()) check("request", engine->requestRemoteVideoKeyFrame(stream.c_str()));
        } else if (kind == "sealed_input") {
#ifdef _WIN32
            const auto &encoded = msg.at("packet").get_ref<const std::string &>();
            uint8_t data[512];
            DWORD size = sizeof data;
            if (valid(encoded, 684) && CryptStringToBinaryA(encoded.c_str(), static_cast<DWORD>(encoded.size()),
                CRYPT_STRING_BASE64, data, &size, nullptr, nullptr) && size > 28 && size <= sizeof data)
                room->sendUserBinaryMessage(peer.c_str(), static_cast<int>(size), data);
#endif
        } else throw Failure{"command", -1};
    }

public:
    void open(const Json &ticket) {
        app = ticket.at("appId").get<std::string>();
        roomId = ticket.at("room").get<std::string>();
        uid = ticket.at("uid").get<std::string>();
        peer = ticket.at("peer").get<std::string>();
        const auto &token = ticket.at("token").get_ref<const std::string &>();
        const auto &role = ticket.at("role");
        const auto &profile = ticket.at("profile");
        publisher = role == "publish";
        if (!valid(app, 24) || app.size() != 24 || !valid(roomId, 128) || !valid(uid, 128) ||
            !valid(peer, 128) || peer == uid || !valid(token, 4096) || (!publisher && role != "subscribe") ||
            ticket.value("inputOnly", false)) throw Failure{"ticket", -1};
        auto number = [&](const char *key, int min, int max) {
            const auto &value = ticket.at(key);
            if (!value.is_number_integer() || value < min || value > max) throw Failure{"ticket", -2};
            return value.get<int>();
        };
        encoder.width = number("width", 2, 4096);
        encoder.height = number("height", 2, 4096);
        encoder.frame_rate = number("fps", 1, 60);
        encoder.max_bitrate = number("kbps", 250, 24000);
        RTCRoomConfig config{};
        if (profile == "low") config.room_profile_type = kRoomProfileTypeLowLatency;
        else if (profile == "game-streaming") config.room_profile_type = kRoomProfileTypeGameStreaming;
        else if (profile != "default") throw Failure{"ticket", -3};
        config.is_auto_publish_audio = config.is_auto_publish_video = false;
        config.is_auto_subscribe_audio = config.is_auto_subscribe_video = false;
        LogConfig logs{};
        logs.log_level = LocalLogLevel::kNone;
        check("logs", IRTCEngine::setLogConfig(logs));
        EngineConfig ec{};
        ec.app_id = app.c_str();
        engine = IRTCEngine::createRTCEngine(ec, this);
        if (!engine) throw Failure{"engine", -1};
        if (publisher) {
            check("source", engine->setVideoSourceType(kVideoSourceTypeEncodedWithoutAutoSimulcast));
            check("handler", engine->setExternalVideoEncoderEventHandler(this));
            check("layers", engine->setLocalSimulcastMode(kVideoSimulcastModeOnlyOne));
            check("encoder", engine->setVideoEncoderConfig(encoder));
        } else check("observer", engine->registerRemoteEncodedVideoFrameObserver(this));
        room = engine->createRTCRoom(roomId.c_str());
        if (!room) throw Failure{"room", -1};
        check("delegate", room->setRTCRoomEventHandler(this));
        UserInfo user{};
        user.uid = uid.c_str();
        user.extra_info = "";
        check("join", room->joinRoom(token.c_str(), user, true, config));
    }

    void run() {
        // A blocked reader is released with the process after an SDK error.
        // The session and queue have process lifetime.
        std::thread([this] {
            uint8_t type;
            Bytes packet;
            while (readPacket(type, packet)) {
                queue.put([this, type, data = std::move(packet)] {
                    if (type == video) sendVideo(data);
                    else command(Json::parse(data));
                }, true);
            }
            queue.put([this] { queue.stop(); }, true);
        }).detach();
        queue.run();
    }

    void close() {
        queue.stop();
        if (room) {
            room->setRTCRoomEventHandler(nullptr);
            if (publisher) room->publishStreamVideo(false);
            room->leaveRoom();
            room->destroy();
        }
        if (engine) {
            if (publisher) engine->setExternalVideoEncoderEventHandler(nullptr);
            else engine->registerRemoteEncodedVideoFrameObserver(nullptr);
            IRTCEngine::destroyRTCEngine();
        }
    }
};
} // namespace

int main() {
    // SDK diagnostics must never corrupt the protocol or reach a renderer.
#ifdef _WIN32
    SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_APPLICATION_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (_setmode(_fileno(stdin), _O_BINARY) < 0 || _setmode(_fileno(stdout), _O_BINARY) < 0) return 1;
    output = _fdopen(_dup(_fileno(stdout)), "wb");
    if (!output || !std::freopen("NUL", "w", stdout)) return 1;
#else
    output = fdopen(dup(STDOUT_FILENO), "wb");
    if (!output || !std::freopen("/dev/null", "w", stdout)) return 1;
#endif
    static Session session;
    int code = 0;
    try {
        uint8_t type;
        Bytes bytes;
        if (!readPacket(type, bytes) || type != control) return 2;
        session.open(Json::parse(bytes));
        std::fill(bytes.begin(), bytes.end(), 0);
        session.run();
    } catch (const Failure &failure) {
        notify({{"type", "error"}, {"op", failure.op}, {"code", failure.code}});
        code = 2;
    } catch (...) {
        // JSON and SDK exception messages can include private values.
        notify({{"type", "error"}, {"op", "format"}, {"code", -1}});
        code = 2;
    }
    session.close();
    std::_Exit(code);
}
