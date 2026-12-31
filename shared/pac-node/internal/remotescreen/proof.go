package remotescreen

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"regexp"
	"time"
)

// A proof is scoped to the exact registered Mac, requested mode and a nonce unique to this stream.
var targetID = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`)

func ControllerProof(ctx context.Context, input *bufio.Reader, output io.Writer, key, mode, target string) (string, error) {
	send := func(v any) error { return json.NewEncoder(output).Encode(v) }
	recv := func() ([]byte, error) { return input.ReadSlice('\n') }
	return controllerProof(ctx, send, recv, key, mode, target)
}

// ControllerProof2 is the same exchange over protocol 2 control frames.
func ControllerProof2(ctx context.Context, input io.Reader, output io.Writer, key, mode, target string) (string, error) {
	send := func(v any) error {
		data, err := json.Marshal(v)
		if err != nil {
			return err
		}
		return WriteFrame(output, FrameControl, data)
	}
	recv := func() ([]byte, error) {
		_, payload, err := ReadFrame(input, FrameControl)
		if err == nil && !isJSONObject(payload) {
			err = errors.New("无效的控制端身份响应。")
		}
		return payload, err
	}
	return controllerProof(ctx, send, recv, key, mode, target)
}

func controllerProof(ctx context.Context, send func(any) error, recv func() ([]byte, error), key, mode, target string) (string, error) {
	if key == "" || !targetID.MatchString(target) {
		return "", nil
	}
	publicBytes, err := base64.RawURLEncoding.Strict().DecodeString(key)
	if err != nil || len(publicBytes) != 65 || base64.RawURLEncoding.EncodeToString(publicBytes) != key {
		return "", errors.New("无效的控制端公钥。")
	}
	pub, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), publicBytes)
	if err != nil {
		return "", errors.New("无效的控制端公钥。")
	}
	var raw [32]byte
	if _, err = rand.Read(raw[:]); err != nil {
		return "", err
	}
	nonce := base64.RawURLEncoding.EncodeToString(raw[:])
	challenge := struct {
		Type   string `json:"type"`
		Nonce  string `json:"nonce"`
		Mode   string `json:"mode"`
		Target string `json:"target"`
	}{"controller_challenge", nonce, mode, target}
	if err = send(challenge); err != nil {
		return "", err
	}
	// The command exits on timeout/disconnect; hand the buffered reader on only after this reader returns.
	type response struct {
		id  string
		err error
	}
	done := make(chan response, 1)
	go func() {
		for {
			line, err := recv()
			if err != nil {
				done <- response{err: err}
				return
			}
			var msg struct {
				Type      string
				Signature string
			}
			if json.Unmarshal(line, &msg) != nil {
				done <- response{err: errors.New("无效的控制端身份响应。")}
				return
			}
			switch msg.Type {
			case "ping":
				continue
			case "stop":
				done <- response{err: context.Canceled}
				return
			case "controller_proof":
				if msg.Signature == "" {
					done <- response{}
					return
				} // An incapable controller may proceed with local consent.
				sig, err := base64.RawURLEncoding.Strict().DecodeString(msg.Signature)
				digest := sha256.Sum256([]byte("pac-screen-host-v1\n" + nonce + "\n" + mode + "\n" + target + "\n" + key))
				if err == nil && len(sig) == 64 && ecdsa.Verify(pub, digest[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
					id := sha256.Sum256([]byte(key))
					done <- response{id: hex.EncodeToString(id[:])}
					return
				}
			}
			done <- response{err: errors.New("控制端身份验证失败。")}
			return
		}
	}()
	timer := time.NewTimer(10 * time.Second)
	defer timer.Stop()
	select {
	case r := <-done:
		return r.id, r.err
	case <-ctx.Done():
		return "", ctx.Err()
	case <-timer.C:
		return "", errors.New("控制端身份验证已超时。")
	}
}
