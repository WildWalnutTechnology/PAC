package channel

import (
	"crypto/ed25519"
	"errors"
	"math/rand/v2"
	"time"
)

// ProofMessage 是设备签名的内容：nonce || device_id。
func ProofMessage(nonce []byte, deviceID string) []byte {
	m := make([]byte, 0, len(nonce)+len(deviceID))
	m = append(m, nonce...)
	return append(m, deviceID...)
}

// SignProof 用设备签名密钥对 Challenge 签名。
func SignProof(key ed25519.PrivateKey, nonce []byte, deviceID string) ([]byte, error) {
	if len(nonce) < 16 {
		return nil, errors.New("challenge nonce too short")
	}
	return ed25519.Sign(key, ProofMessage(nonce, deviceID)), nil
}

// VerifyProof 是云电脑那一侧的校验（这里给测试和参考实现用）。
func VerifyProof(pub ed25519.PublicKey, nonce []byte, deviceID string, sig []byte) bool {
	return len(pub) == ed25519.PublicKeySize && ed25519.Verify(pub, ProofMessage(nonce, deviceID), sig)
}

// Backoff 是带随机抖动的指数退避：Min 起步，每次翻倍，最多 Max。
// 每次实际等待时间在 [d/2, d] 之间均匀分布。
type Backoff struct {
	Min, Max time.Duration
	n        int
}

// Next 返回下一次要等的时间。
func (b *Backoff) Next() time.Duration {
	min, max := b.Min, b.Max
	if min <= 0 {
		min = time.Second
	}
	if max < min {
		max = 60 * time.Second
	}
	d := min
	for i := 0; i < b.n && d < max; i++ {
		d *= 2
	}
	if d > max {
		d = max
	}
	b.n++
	half := d / 2
	return half + time.Duration(rand.Int64N(int64(d-half)+1))
}

// Reset 在连接成功后调用。
func (b *Backoff) Reset() { b.n = 0 }
