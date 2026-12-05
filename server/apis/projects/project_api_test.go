package projects

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
	"github.com/shrewx/ginx/pkg/statuserror"
)

func TestProjectAPICRUDPreservesDirectoryOrderAndLocalFiles(t *testing.T) {
	database, err := dbhelper.NewDB(conf.DB{
		Type:    conf.Sqlite,
		DBName:  filepath.Join(t.TempDir(), "project-api.db"),
		Migrate: true,
	})
	if err != nil {
		t.Fatalf("create test database: %v", err)
	}
	sqlDB, err := database.DB.DB()
	if err != nil {
		t.Fatalf("get sql database: %v", err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })

	previousProjects := global.ProjectControllerManager
	previousSources := global.ProjectSourceControllerManager
	previousTransactions := global.TransactionControllerManager
	previousWakers := global.WakerControllerManager
	previousTeams := global.ChannelControllerManager
	t.Cleanup(func() {
		global.ProjectControllerManager = previousProjects
		global.ProjectSourceControllerManager = previousSources
		global.TransactionControllerManager = previousTransactions
		global.WakerControllerManager = previousWakers
		global.ChannelControllerManager = previousTeams
	})

	global.ProjectControllerManager = controllers.NewProjectController(database.DB)
	global.ProjectSourceControllerManager = controllers.NewProjectSourceController(database.DB)
	global.WakerControllerManager = controllers.NewWakerController(database.DB)
	global.ChannelControllerManager = controllers.NewChannelController(database.DB)
	global.TransactionControllerManager = controllers.NewTransactionController(
		dbhelper.NewGormTransactionManager(database.DB),
	)

	ctx, _ := gin.CreateTestContext(nil)
	for _, id := range []string{"first-partner", "second-partner"} {
		if err := global.WakerControllerManager.Create(ctx, models.Waker{ID: id, Name: id}); err != nil {
			t.Fatal(err)
		}
	}
	firstDirectory := t.TempDir()
	secondDirectory := t.TempDir()
	resolvedFirstDirectory, err := filepath.EvalSymlinks(firstDirectory)
	if err != nil {
		t.Fatalf("resolve first directory: %v", err)
	}
	resolvedSecondDirectory, err := filepath.EvalSymlinks(secondDirectory)
	if err != nil {
		t.Fatalf("resolve second directory: %v", err)
	}

	create := CreateProject{
		Body: ProjectInput{
			Name:  " NeuxBot ",
			Brief: " 多目录项目 ",
			Directories: []ProjectDirectoryInput{
				{Path: secondDirectory},
				{Path: firstDirectory},
			},
		},
	}
	if err := create.Validate(ctx); err != nil {
		t.Fatalf("validate create project: %v", err)
	}
	createdValue, err := create.Output(ctx)
	if err != nil {
		t.Fatalf("create project: %v", err)
	}
	createdResponse, ok := createdValue.(CreateProjectResponse)
	if !ok {
		t.Fatalf("create response type = %T", createdValue)
	}
	createdProject, err := global.ProjectControllerManager.Get(ctx, createdResponse.ProjectID)
	if err != nil {
		t.Fatalf("get created project: %v", err)
	}
	createdDirectories, err := global.ProjectControllerManager.ListDirectories(ctx, createdResponse.ProjectID)
	if err != nil {
		t.Fatalf("list created project sources: %v", err)
	}
	created := projectResource(createdProject, createdDirectories)
	if created.Name != "NeuxBot" || created.Brief != "多目录项目" {
		t.Fatalf("created project = %+v", created)
	}
	if len(created.Sources) != 2 || created.Sources[0].Path != resolvedSecondDirectory ||
		created.Sources[1].Path != resolvedFirstDirectory {
		t.Fatalf("created sources = %+v", created.Sources)
	}
	if !created.Sources[0].IsDefault || !created.Sources[0].LoadInstructions ||
		created.Sources[1].IsDefault || !created.Sources[1].LoadInstructions {
		t.Fatalf("created directory defaults = %+v", created.Sources)
	}

	duplicate := CreateProject{
		Body: ProjectInput{
			Name: created.Name,
			Directories: []ProjectDirectoryInput{{
				Path:      firstDirectory,
				IsDefault: true,
			}},
		},
	}
	if err := duplicate.Validate(ctx); err != nil {
		t.Fatalf("validate duplicate project: %v", err)
	}
	if _, err := duplicate.Output(ctx); !errors.Is(err, status_error.ProjectNameConflict) {
		t.Fatalf("duplicate project error = %v", err)
	}

	loadInstructions := false
	update := UpdateProject{
		ProjectID: created.ID,
		Body: ProjectInput{
			Name:  "NeuxBot 2",
			Brief: "更新后",
			Directories: []ProjectDirectoryInput{
				{Path: firstDirectory, LoadInstructions: &loadInstructions},
				{Path: secondDirectory, IsDefault: true},
			},
		},
	}
	if err := update.Validate(ctx); err != nil {
		t.Fatalf("validate update project: %v", err)
	}
	if _, err := update.Output(ctx); err != nil {
		t.Fatalf("update project: %v", err)
	}
	updatedProject, err := global.ProjectControllerManager.Get(ctx, created.ID)
	if err != nil {
		t.Fatalf("get updated project: %v", err)
	}
	updatedDirectories, err := global.ProjectControllerManager.ListDirectories(ctx, created.ID)
	if err != nil {
		t.Fatalf("list updated project sources: %v", err)
	}
	updated := projectResource(updatedProject, updatedDirectories)
	if len(updated.Sources) != 2 || updated.Sources[0].Path != resolvedFirstDirectory ||
		updated.Sources[1].Path != resolvedSecondDirectory {
		t.Fatalf("updated project = %+v", updated)
	}
	if updated.Sources[0].LoadInstructions || !updated.Sources[1].LoadInstructions ||
		updated.Sources[0].IsDefault || !updated.Sources[1].IsDefault {
		t.Fatalf("updated directory settings = %+v", updated.Sources)
	}

	secondCreate := create
	secondCreate.Body.Name = updated.Name
	secondCreate.Body.Shared = true
	secondValue, err := secondCreate.Output(ctx)
	if err != nil {
		t.Fatal(err)
	}
	secondID := secondValue.(CreateProjectResponse).ProjectID
	listing := ListProjects{Search: updated.Name, PageSize: 20}
	value, err := listing.Output(ctx)
	if err != nil {
		t.Fatal(err)
	}
	page := value.(ListProjectsResponse)
	if page.TotalSize != 2 || len(page.Resources) != 2 || page.Resources[0].Shared == page.Resources[1].Shared {
		t.Fatalf("workspace catalog did not return both same-name projects: %+v", page)
	}
	for _, project := range page.Resources {
		if len(project.Sources) != 2 || !project.Available {
			t.Fatalf("workspace list omitted project directories: %+v", project)
		}
	}
	listing.ProjectIDs = secondID
	value, err = listing.Output(ctx)
	if err != nil || value.(ListProjectsResponse).TotalSize != 1 || !value.(ListProjectsResponse).Resources[0].Shared {
		t.Fatalf("workspace lookup by ID: %+v %v", value, err)
	}
	t.Run("create and use selects the new personal project for one partner", func(t *testing.T) {
		input := create
		input.Body.Name = "伙伴新建项目"
		input.SelectionWakerID = "missing-partner"
		if _, err := input.Output(ctx); !util.HasStatusCode(err, status_error.WakerNotFound) {
			t.Fatalf("create for a missing partner: %v", err)
		}
		store := global.ProjectControllerManager
		if count, err := store.Count(ctx, input.Body.Name, nil); err != nil || count != 0 {
			t.Fatalf("failed create left a project in the catalog: %d %v", count, err)
		}
		input.SelectionWakerID = "first-partner"
		result, err := input.Output(ctx)
		if err != nil {
			t.Fatal(err)
		}
		id := result.(CreateProjectResponse).ProjectID
		first, err := store.ListSelected(ctx, "first-partner", input.Body.Name, nil, 10, 0)
		if err != nil || len(first) != 1 || first[0].ID != id || first[0].Shared {
			t.Fatalf("first partner did not select the new personal project: %+v %v", first, err)
		}
		second, err := store.ListSelected(ctx, "second-partner", input.Body.Name, nil, 10, 0)
		if err != nil || len(second) != 0 {
			t.Fatalf("second partner acquired the project: %+v %v", second, err)
		}
	})
	t.Run("workspace projects must be selected separately by each partner", func(t *testing.T) {
		selected := func(wakerID string, only bool) ListProjectsResponse {
			t.Helper()
			list := ListProjects{SelectionWakerID: wakerID, SelectedOnly: only, Search: updated.Name, PageNum: 1, PageSize: 1}
			if !only {
				list.ProjectIDs = secondID
			}
			value, err := list.Output(ctx)
			if err != nil {
				t.Fatal(err)
			}
			return value.(ListProjectsResponse)
		}
		assertSelection := func(wakerID string, want bool) {
			t.Helper()
			page := selected(wakerID, false)
			if page.TotalSize != 1 || len(page.Resources) != 1 || page.Resources[0].Selected == nil || *page.Resources[0].Selected != want {
				t.Fatalf("catalog selection for %s: %+v, want %t", wakerID, page, want)
			}
			page = selected(wakerID, true)
			if want && (page.TotalSize != 1 || len(page.Resources) != 1 || page.Resources[0].ID != secondID) ||
				!want && (page.TotalSize != 0 || len(page.Resources) != 0) {
				t.Fatalf("selected-only projects for %s: %+v, want %t", wakerID, page, want)
			}
		}
		change := func(wakerID string, selected bool) {
			t.Helper()
			input := SetPartnerProjectSelection{WakerID: wakerID, ProjectID: secondID, Body: PartnerProjectSelectionInput{Selected: &selected}}
			if _, err := input.Output(ctx); err != nil {
				t.Fatal(err)
			}
		}
		assertSelection("first-partner", false)
		assertSelection("second-partner", false)
		change("first-partner", true)
		change("first-partner", true)
		assertSelection("first-partner", true)
		assertSelection("second-partner", false)
		change("first-partner", false)
		change("first-partner", false)
		assertSelection("first-partner", false)
		change("first-partner", true)
		change("second-partner", true)
		if err := global.TransactionControllerManager.Transaction(ctx, func(tx context.Context) error {
			return global.WakerControllerManager.Delete(tx, "second-partner")
		}); err != nil {
			t.Fatal(err)
		}
		if ids, err := global.ProjectControllerManager.SelectedIDs(ctx, "second-partner", []string{secondID}); err != nil || len(ids) != 0 {
			t.Fatalf("deleting a partner retained selections: %v %v", ids, err)
		}
		assertSelection("first-partner", true)
	})
	t.Run("team project selection scopes catalog and routed work", func(t *testing.T) {
		const team = "deliver-team"
		if err := global.ChannelControllerManager.Create(ctx, models.Channel{ID: team, Name: team, LeadWakerID: "first-partner"},
			[]models.ChannelMember{{ChannelID: team, WakerID: "first-partner"}}); err != nil {
			t.Fatal(err)
		}
		conv := models.MainConversation{SubjectType: "team", SubjectID: team}
		store := global.ProjectControllerManager
		if err := mainconversation.ValidateRoutedProjectSelection(ctx, store, conv, "first-partner", secondID); !util.HasStatusCode(err, status_error.MainConversationProjectRequired) {
			t.Fatalf("routing used the leader's separate project selection: %v", err)
		}
		selected := true
		op := SetTeamProjectSelection{ChannelID: team, ProjectID: secondID, Body: PartnerProjectSelectionInput{Selected: &selected}}
		if _, err := op.Output(ctx); err != nil {
			t.Fatal(err)
		}
		list := ListProjects{SelectionTeamID: team, SelectedOnly: true, PageNum: 1, PageSize: 20}
		value, err := list.Output(ctx)
		if err != nil {
			t.Fatal(err)
		}
		page := value.(ListProjectsResponse)
		if page.TotalSize != 1 || len(page.Resources) != 1 || page.Resources[0].ID != secondID || !page.Resources[0].Available {
			t.Fatalf("team catalog did not return its selected project: %+v", page)
		}
		if err := mainconversation.ValidateRoutedProjectSelection(ctx, store, conv, "first-partner", secondID); err != nil {
			t.Fatal(err)
		}
	})

	if _, err := (&DeleteProject{ProjectID: secondID}).Output(ctx); err != nil {
		t.Fatal(err)
	}
	if ids, err := global.ProjectControllerManager.SelectedIDs(ctx, "first-partner", []string{secondID}); err != nil || len(ids) != 0 {
		t.Fatalf("deleting a project retained selections: %v %v", ids, err)
	}

	if ids, err := global.ProjectControllerManager.TeamSelectedIDs(ctx, "deliver-team", []string{secondID}); err != nil || len(ids) != 0 {
		t.Fatalf("deleting a project retained team selections: %v %v", ids, err)
	}

	remove := DeleteProject{ProjectID: created.ID}
	if _, err := remove.Output(ctx); err != nil {
		t.Fatalf("delete project: %v", err)
	}
	if _, err := os.Stat(firstDirectory); err != nil {
		t.Fatalf("first local directory changed after delete: %v", err)
	}
	if _, err := os.Stat(secondDirectory); err != nil {
		t.Fatalf("second local directory changed after delete: %v", err)
	}
	if _, err := global.ProjectControllerManager.Get(ctx, created.ID); err != nil {
		var commonErr statuserror.CommonError
		if !errors.As(err, &commonErr) ||
			commonErr.Code() != status_error.ProjectNotFound.Code() {
			t.Fatalf("get deleted project error = %v", err)
		}
	} else {
		t.Fatal("deleted project lookup succeeded")
	}
	var bindingCount int64
	if err := database.DB.Model(&models.ProjectSourceBinding{}).
		Where("project_id IN ?", []string{created.ID, secondID}).
		Count(&bindingCount).Error; err != nil {
		t.Fatalf("count deleted bindings: %v", err)
	}
	if bindingCount != 0 {
		t.Fatalf("binding count after delete = %d, want 0", bindingCount)
	}
}

func TestProjectInputRejectsDuplicateDirectories(t *testing.T) {
	directory := t.TempDir()

	enabled := true
	_, err := resolveProjectDirectories(ProjectInput{
		Directories: []ProjectDirectoryInput{
			{Path: directory, LoadInstructions: &enabled, IsDefault: true},
			{Path: directory, LoadInstructions: &enabled},
		},
	})
	if !errors.Is(err, status_error.BadRequest) {
		t.Fatalf("duplicate directory error = %v", err)
	}
}
