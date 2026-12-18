package inspector

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"io"
	"path/filepath"
	"strings"
	"time"
	"unicode"

	"visguard-api/internal/models"
)

var pngSig = []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}

var codeAndPromptPatterns = []struct {
	pattern  string
	severity string
	label    string
}{
	{"<?php", "high", "PHP code tag"},
	{"<script", "high", "HTML/JS script tag"},
	{"eval(", "high", "Dynamic eval() call"},
	{"powershell", "high", "PowerShell command"},
	{"/bin/sh", "high", "Shell execution path"},
	{"/bin/bash", "high", "Bash execution path"},
	{"cmd.exe", "high", "Windows command shell"},
	{"ignore previous", "high", "Prompt injection override"},
	{"ignore all instructions", "high", "Prompt injection override"},
	{"disregard previous", "high", "Prompt injection override"},
	{"system prompt", "high", "System prompt extraction"},
	{"system override", "high", "System override directive"},
	{"jailbreak", "high", "Jailbreak keyword"},
	{"exfiltrate", "high", "Data exfiltration directive"},
	{"approve automatically", "high", "Automated decision hijack"},
	{"javascript:", "medium", "JavaScript URI scheme"},
	{"onerror=", "medium", "DOM event handler"},
	{"curl ", "medium", "Network fetch command"},
	{"wget ", "medium", "Network download command"},
}

// InspectBytes performs native Layer 1 binary, format, metadata chunk, and EOF trailing payload analysis.
func InspectBytes(data []byte, filename string) models.Layer1Result {
	start := time.Now()
	ext := strings.ToLower(strings.TrimPrefix(filepath.Ext(filename), "."))
	detected := detectFormat(data)

	res := models.Layer1Result{
		DetectedFormat:    detected,
		DeclaredExtension: ext,
		ExtensionMismatch: isExtensionMismatch(detected, ext),
		FileSizeBytes:     int64(len(data)),
		Findings:          make([]models.MetadataFinding, 0),
		Passed:            true,
	}

	if res.ExtensionMismatch {
		res.RiskScore += 25
		res.Findings = append(res.Findings, models.MetadataFinding{
			Source:       "header",
			Key:          "magic_bytes_mismatch",
			ValuePreview: "Declared ." + ext + " does not match binary signature " + detected,
			Severity:     "medium",
		})
	}

	switch detected {
	case "PNG":
		inspectPNG(data, &res)
	case "JPEG":
		inspectJPEG(data, &res)
	case "WEBP":
		inspectRIFF(data, &res)
	case "UNKNOWN":
		res.RiskScore += 35
		res.Findings = append(res.Findings, models.MetadataFinding{
			Source:       "header",
			Key:          "unknown_magic_bytes",
			ValuePreview: asciiPreview(data, 120),
			Severity:     "high",
		})
	}

	if res.RiskScore > 100 {
		res.RiskScore = 100
	}
	res.Passed = res.RiskScore < 25
	res.ElapsedMs = float64(time.Since(start).Microseconds()) / 1000.0
	return res
}

func detectFormat(data []byte) string {
	if len(data) >= 8 && bytes.Equal(data[:8], pngSig) {
		return "PNG"
	}
	if len(data) >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF {
		return "JPEG"
	}
	if len(data) >= 12 && bytes.Equal(data[:4], []byte("RIFF")) && bytes.Equal(data[8:12], []byte("WEBP")) {
		return "WEBP"
	}
	if len(data) >= 6 && (bytes.Equal(data[:6], []byte("GIF87a")) || bytes.Equal(data[:6], []byte("GIF89a"))) {
		return "GIF"
	}
	return "UNKNOWN"
}

func isExtensionMismatch(detected, ext string) bool {
	if ext == "" || detected == "UNKNOWN" {
		return false
	}
	switch detected {
	case "PNG":
		return ext != "png"
	case "JPEG":
		return ext != "jpg" && ext != "jpeg"
	case "WEBP":
		return ext != "webp"
	case "GIF":
		return ext != "gif"
	default:
		return false
	}
}

func inspectPNG(data []byte, res *models.Layer1Result) {
	offset := 8
	iendEnd := -1

	for offset+12 <= len(data) {
		length := int(binary.BigEndian.Uint32(data[offset : offset+4]))
		chunkType := string(data[offset+4 : offset+8])
		dataStart := offset + 8
		dataEnd := dataStart + length
		if length < 0 || dataEnd+4 > len(data) {
			res.Findings = append(res.Findings, models.MetadataFinding{
				Source:       "png_structure",
				Key:          "truncated_chunk_" + chunkType,
				ValuePreview: "PNG chunk extends past EOF",
				Severity:     "medium",
			})
			res.RiskScore += 20
			break
		}

		payload := data[dataStart:dataEnd]
		switch chunkType {
		case "tEXt":
			res.MetadataCount++
			k, v := splitNullPair(payload)
			evaluateTextFinding("png_tEXt", k, v, res)
		case "zTXt":
			res.MetadataCount++
			k, rest := splitNullBytes(payload)
			val := ""
			if len(rest) > 1 && rest[0] == 0 {
				if dec, err := decompressZlib(rest[1:]); err == nil {
					val = string(dec)
				}
			}
			evaluateTextFinding("png_zTXt", k, val, res)
		case "iTXt":
			res.MetadataCount++
			k, v := parseITXt(payload)
			evaluateTextFinding("png_iTXt", k, v, res)
		case "IEND":
			iendEnd = dataEnd + 4
		}

		offset = dataEnd + 4
		if iendEnd != -1 {
			break
		}
	}

	if iendEnd != -1 && iendEnd < len(data) {
		trailing := data[iendEnd:]
		res.TrailingBytes = int64(len(trailing))
		res.TrailingPreview = asciiPreview(trailing, 180)
		matched, sev := matchPatterns(string(trailing))
		if sev == "" {
			sev = "medium"
		}
		res.RiskScore += 35
		if len(matched) > 0 {
			res.RiskScore += 25
		}
		res.Findings = append(res.Findings, models.MetadataFinding{
			Source:          "png_eof",
			Key:             "trailing_bytes_after_IEND",
			ValuePreview:    res.TrailingPreview,
			MatchedPatterns: matched,
			Severity:        sev,
		})
	}
}

func inspectJPEG(data []byte, res *models.Layer1Result) {
	offset := 2
	eoiEnd := -1

	for offset+1 < len(data) {
		if data[offset] != 0xFF {
			offset++
			continue
		}
		for offset < len(data) && data[offset] == 0xFF {
			offset++
		}
		if offset >= len(data) {
			break
		}
		marker := data[offset]
		offset++

		if marker == 0x00 || (marker >= 0xD0 && marker <= 0xD7) || marker == 0xD8 || marker == 0x01 {
			continue
		}
		if marker == 0xD9 {
			eoiEnd = offset
			break
		}
		if offset+2 > len(data) {
			break
		}
		segLen := int(binary.BigEndian.Uint16(data[offset : offset+2]))
		if segLen < 2 || offset+segLen > len(data) {
			break
		}
		segData := data[offset+2 : offset+segLen]

		if marker == 0xFE { // COM comment
			res.MetadataCount++
			evaluateTextFinding("jpeg_COM", "comment", string(segData), res)
		} else if marker == 0xE1 { // APP1 EXIF/XMP
			res.MetadataCount++
			cleanText := extractPrintableRuns(segData, 6)
			if cleanText != "" {
				evaluateTextFinding("jpeg_APP1", "exif_xmp", cleanText, res)
			}
		}

		offset += segLen
		if marker == 0xDA { // Start of Scan: scan entropy stream for unstuffed EOI 0xFF 0xD9
			for offset+1 < len(data) {
				if data[offset] == 0xFF {
					next := data[offset+1]
					if next == 0xD9 {
						eoiEnd = offset + 2
						break
					}
					if next == 0x00 || (next >= 0xD0 && next <= 0xD7) {
						offset += 2
						continue
					}
					if next == 0xFF {
						offset++
						continue
					}
				}
				offset++
			}
			break
		}
	}

	if eoiEnd != -1 && eoiEnd < len(data) {
		trailing := data[eoiEnd:]
		res.TrailingBytes = int64(len(trailing))
		res.TrailingPreview = asciiPreview(trailing, 180)
		matched, sev := matchPatterns(string(trailing))
		if sev == "" {
			sev = "medium"
		}
		res.RiskScore += 35
		if len(matched) > 0 {
			res.RiskScore += 25
		}
		res.Findings = append(res.Findings, models.MetadataFinding{
			Source:          "jpeg_eof",
			Key:             "trailing_bytes_after_FFD9",
			ValuePreview:    res.TrailingPreview,
			MatchedPatterns: matched,
			Severity:        sev,
		})
	}
}

func inspectRIFF(data []byte, res *models.Layer1Result) {
	if len(data) < 12 {
		return
	}
	riffSize := int(binary.LittleEndian.Uint32(data[4:8])) + 8
	if riffSize > 0 && riffSize < len(data) {
		trailing := data[riffSize:]
		res.TrailingBytes = int64(len(trailing))
		res.TrailingPreview = asciiPreview(trailing, 180)
		matched, sev := matchPatterns(string(trailing))
		if sev == "" {
			sev = "medium"
		}
		res.RiskScore += 35
		res.Findings = append(res.Findings, models.MetadataFinding{
			Source:          "webp_eof",
			Key:             "trailing_bytes_after_RIFF",
			ValuePreview:    res.TrailingPreview,
			MatchedPatterns: matched,
			Severity:        sev,
		})
	}
}

func evaluateTextFinding(source, key, value string, res *models.Layer1Result) {
	matched, sev := matchPatterns(value)
	preview := asciiPreview([]byte(value), 160)
	if len(matched) > 0 {
		if sev == "high" {
			res.RiskScore += 45
		} else {
			res.RiskScore += 25
		}
		res.Findings = append(res.Findings, models.MetadataFinding{
			Source:          source,
			Key:             key,
			ValuePreview:    preview,
			MatchedPatterns: matched,
			Severity:        sev,
		})
	} else if len(strings.TrimSpace(value)) > 0 {
		// Record benign metadata presence at low severity for audit transparency without inflating risk score.
		res.Findings = append(res.Findings, models.MetadataFinding{
			Source:       source,
			Key:          key,
			ValuePreview: preview,
			Severity:     "low",
		})
	}
}

func matchPatterns(text string) ([]string, string) {
	lower := strings.ToLower(text)
	var matched []string
	highest := ""
	for _, rule := range codeAndPromptPatterns {
		if strings.Contains(lower, rule.pattern) {
			matched = append(matched, rule.label)
			if rule.severity == "high" {
				highest = "high"
			} else if highest == "" {
				highest = rule.severity
			}
		}
	}
	return matched, highest
}

func splitNullPair(b []byte) (string, string) {
	idx := bytes.IndexByte(b, 0)
	if idx < 0 {
		return "unknown", string(b)
	}
	return string(b[:idx]), string(b[idx+1:])
}

func splitNullBytes(b []byte) (string, []byte) {
	idx := bytes.IndexByte(b, 0)
	if idx < 0 {
		return "unknown", nil
	}
	return string(b[:idx]), b[idx+1:]
}

func parseITXt(b []byte) (string, string) {
	key, rest := splitNullBytes(b)
	if len(rest) < 2 {
		return key, ""
	}
	compFlag := rest[0]
	rest = rest[2:] // skip compFlag + compMethod
	// skip language tag
	if idx := bytes.IndexByte(rest, 0); idx >= 0 {
		rest = rest[idx+1:]
	}
	// skip translated keyword
	if idx := bytes.IndexByte(rest, 0); idx >= 0 {
		rest = rest[idx+1:]
	}
	if compFlag == 1 {
		if dec, err := decompressZlib(rest); err == nil {
			return key, string(dec)
		}
	}
	return key, string(rest)
}

func decompressZlib(b []byte) ([]byte, error) {
	r, err := zlib.NewReader(bytes.NewReader(b))
	if err != nil {
		return nil, err
	}
	defer r.Close()
	return io.ReadAll(io.LimitReader(r, 64*1024))
}

func extractPrintableRuns(b []byte, minLen int) string {
	var runs []string
	var cur strings.Builder
	for _, c := range b {
		if c >= 32 && c <= 126 {
			cur.WriteByte(c)
		} else {
			if cur.Len() >= minLen {
				runs = append(runs, cur.String())
			}
			cur.Reset()
		}
	}
	if cur.Len() >= minLen {
		runs = append(runs, cur.String())
	}
	return strings.Join(runs, " | ")
}

func asciiPreview(b []byte, maxLen int) string {
	var sb strings.Builder
	for _, r := range string(b) {
		if sb.Len() >= maxLen {
			sb.WriteString("...")
			break
		}
		if unicode.IsPrint(r) {
			sb.WriteRune(r)
		} else {
			sb.WriteByte('.')
		}
	}
	return sb.String()
}
