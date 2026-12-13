package messageview

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
)

func TestTraceToolDetailsUseOnlyNativeValues(t *testing.T) {
	input, output := traceToolPreview(constants.RuntimeIDCodex, json.RawMessage(`{
		"kind":"search","title":"find a value",
		"content":[{"type":"content","content":{"type":"text","text":"found"}},
			{"type":"content","content":{"type":"image","data":"private-body"}}],
		"locations":[{"path":"private-path"}],"terminalOutput":"private-delta"
	}`), 1024)
	if input != "find a value" || output != "found" {
		t.Fatalf("incorrect search preview: %q %q", input, output)
	}
	for _, item := range []string{
		`{"kind":"execute","title":"not a command","output":null}`,
		`{"input":null,"output":"","terminalOutput":"-----BEGIN PRIVATE KEY-----\nprivate"}`,
		`{"input":null,"output":{"type":"reasoning","text":"private"}}`,
		`{"input":"  ","content":[]}`,
	} {
		in, out := traceToolPreview(constants.RuntimeIDClaude, json.RawMessage(item), 1024)
		if in != "" || out != "" {
			t.Fatalf("unexpected payload: %q %q", in, out)
		}
	}
}

func TestTraceToolMasksStructuredAndEmbeddedCredentials(t *testing.T) {
	input, output := traceToolPreview(constants.RuntimeIDCodex, json.RawMessage(`{
		"input":{"cmd":["curl","--token","private1","https://user:private2@host/path"],
			"env":{"SOME_VAR":"private3"},"nested":{"apiKey":"private4","password":"private5"},
			"pair":{"name":"client_secret","value":"private14"},"command":"exec --passwd=private15",
			"query":"https://example.org?q=ok&token=private6","_meta":{"field":"private7"}},
		"output":{"result":"ok","thinking":"private8","text":"Authorization: Basic private9\nCookie: private10\nBearer private11\npassword=\"private 12\"\nrun --password private13"}
	}`), 4096)
	if strings.Contains(input+output, "private") || !strings.Contains(input, "curl") || !strings.Contains(output, "ok") {
		t.Fatalf("unsafe detail: %q %q", input, output)
	}
	if input, output := traceToolPreview(constants.RuntimeIDCodex, json.RawMessage(`{"input":"hello","output":"world"}`), 9); input != "hello" || output != "w…" {
		t.Fatalf("exceeded total limit: %q %q", input, output)
	}
}
