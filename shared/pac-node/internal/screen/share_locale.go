package screen

import (
	"embed"
	"strings"
)

// Local consent always follows the host user's UI preferences. Neither the
// peer nor a session request can select the language of a permission prompt.
//
//go:embed share_locales/*.json
var shareCatalogs embed.FS

func shareLocale(preferred []string) string {
	for _, tag := range preferred {
		parts := strings.Split(strings.ToLower(strings.ReplaceAll(strings.TrimSpace(tag), "_", "-")), "-")
		switch parts[0] {
		case "zh":
			if len(parts) > 1 {
				switch parts[1] {
				case "hant", "tw", "hk", "mo":
					continue
				}
			}
			return "zh"
		case "pt":
			return "pt-BR"
		case "de", "en", "es", "fr", "ja", "ko", "pl", "ru", "sv":
			return parts[0]
		}
	}
	return "en"
}

func shareMessages(preferred []string) []byte {
	locale := shareLocale(preferred)
	if locale == "zh" {
		return []byte("{}") // source strings
	}
	data, err := shareCatalogs.ReadFile("share_locales/" + locale + ".json")
	if err != nil {
		data, _ = shareCatalogs.ReadFile("share_locales/en.json")
	}
	return data
}
