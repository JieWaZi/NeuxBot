package wakers

import (
	"context"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/global"
	builtinskills "github.com/JieWaZi/NeuxBot/server/internal/skills/builtin"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

func TestNewPartnerDoesNotInstallApplicationOwnedSystemSkill(t *testing.T) {
	database, err := dbhelper.NewDB(conf.DB{
		Type: conf.Sqlite, DBName: filepath.Join(t.TempDir(), "wakers.db"), Migrate: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	connection, err := database.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = connection.Close() })
	previousWakers, previousPresets := global.WakerControllerManager, global.RolePresetControllerManager
	previousDocuments, previousSkills := global.ProfileDocumentControllerManager, global.SkillControllerManager
	previousTransactions := global.TransactionControllerManager
	previousMain := global.MainConversationService
	t.Cleanup(func() {
		global.WakerControllerManager, global.RolePresetControllerManager = previousWakers, previousPresets
		global.ProfileDocumentControllerManager, global.SkillControllerManager = previousDocuments, previousSkills
		global.TransactionControllerManager = previousTransactions
		global.MainConversationService = previousMain
	})
	global.WakerControllerManager = controllers.NewWakerController(database.DB)
	global.RolePresetControllerManager = controllers.NewRolePresetController(database.DB)
	global.ProfileDocumentControllerManager = controllers.NewProfileDocumentController(database.DB)
	global.SkillControllerManager = controllers.NewSkillController(database.DB)
	global.TransactionControllerManager = controllers.NewTransactionController(dbhelper.NewGormTransactionManager(database.DB))
	global.MainConversationService = mainconversation.New(controllers.NewMainConversationController(database.DB), global.TransactionControllerManager, global.WakerControllerManager, nil)
	ctx := context.Background()
	requestContext, _ := gin.CreateTestContext(nil)
	requestContext.Request = httptest.NewRequest("POST", "/wakers", nil)
	create := &CreateWaker{Body: CreateWakerRequest{
		RequestID: "my-assistant", Name: "My assistant",
	}}
	installer := builtinskills.Installer{
		DataDirectory: t.TempDir(), Skills: global.SkillControllerManager, Transactions: global.TransactionControllerManager,
	}
	if err := installer.EnsureCatalog(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := create.Output(requestContext); err != nil {
		t.Fatal(err)
	}
	wakers, err := global.WakerControllerManager.List(ctx, "", 10, 0)
	if err != nil || len(wakers) != 1 {
		t.Fatalf("created partner: %+v %v", wakers, err)
	}
	enabled, err := global.SkillControllerManager.ListEnabled(ctx, wakers[0].ID)
	if err != nil || len(enabled) != 0 {
		t.Fatalf("system skill must not be stored in editable partner skill state: %+v %v", enabled, err)
	}
}
