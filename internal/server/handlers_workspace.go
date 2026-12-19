package server

import (
	"errors"
	"net/http"

	"milli/internal/api"
)

// The open folder, the folder picker, files and test cases. Paths are relative to the
// open folder ("/"-separated), except the folder picker's, which are absolute.

func (h *handlers) getWorkspace(*http.Request) (api.Workspace, error) {
	return h.cfg.Workspace.Info(), nil
}

// putWorkspace opens a folder, or switches to the temporary files.
func (h *handlers) putWorkspace(_ *http.Request, in api.OpenWorkspaceRequest) (int, any, error) {
	var err error
	switch {
	case in.Temporary && in.Path != "":
		err = badRequest(errors.New("give either path or temporary"))
	case in.Temporary:
		err = h.cfg.Workspace.UseTemporary()
	default:
		err = h.cfg.Workspace.Open(in.Path)
	}
	if err != nil {
		return 0, nil, err
	}
	return http.StatusOK, h.cfg.Workspace.Info(), nil
}

// moveWorkspace moves the temporary files into a folder and opens it.
func (h *handlers) moveWorkspace(_ *http.Request, in api.MoveWorkspaceRequest) (int, any, error) {
	if err := h.cfg.Workspace.MoveTemporary(in.Path, in.Overwrite); err != nil {
		return 0, nil, err
	}
	return http.StatusOK, h.cfg.Workspace.Info(), nil
}

// reveal shows a path in the system's file manager.
func (h *handlers) reveal(_ *http.Request, in api.RevealRequest) (int, any, error) {
	return 0, nil, h.cfg.Workspace.Reveal(in.Path)
}

func (h *handlers) browse(r *http.Request) (api.BrowseResult, error) {
	return h.cfg.Workspace.Browse(r.URL.Query().Get("path"))
}

func (h *handlers) makeFolder(_ *http.Request, in api.MakeFolderRequest) (int, any, error) {
	path, err := h.cfg.Workspace.MakeFolder(in.Parent, in.Name)
	return http.StatusCreated, api.MakeFolderResult{Path: path}, err
}

// listFiles lists every file in the open folder, for quick open.
func (h *handlers) listFiles(*http.Request) (api.FileList, error) { return h.cfg.Workspace.ListFiles() }

func (h *handlers) tree(r *http.Request) (api.TreeResult, error) {
	return h.cfg.Workspace.Tree(r.URL.Query().Get("path"))
}

// readFile is GET /fs/file. With If-None-Match naming the version the page already has, an
// unchanged file is answered 304, without its content: the page asks after every change on
// disk, its own saves included.
func (h *handlers) readFile(w http.ResponseWriter, r *http.Request) {
	file, err := h.cfg.Workspace.Read(r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, err)
		return
	}
	etag := `"` + file.Version + `"`
	w.Header().Set("ETag", etag)
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	writeJSON(w, http.StatusOK, file)
}

func (h *handlers) saveFile(_ *http.Request, in api.SaveFileRequest) (int, any, error) {
	res, err := h.cfg.Workspace.Save(in)
	return http.StatusOK, res, err
}

func (h *handlers) createFile(_ *http.Request, in api.PathRequest) (int, any, error) {
	res, err := h.cfg.Workspace.CreateFile(in.Path)
	return http.StatusCreated, res, err
}

func (h *handlers) createDir(_ *http.Request, in api.PathRequest) (int, any, error) {
	return http.StatusCreated, in, h.cfg.Workspace.CreateDir(in.Path)
}

func (h *handlers) rename(_ *http.Request, in api.RenameRequest) (int, any, error) {
	return http.StatusOK, in, h.cfg.Workspace.Rename(in.From, in.To)
}

// duplicate copies a file or folder next to itself and answers with the copy's path.
func (h *handlers) duplicate(_ *http.Request, in api.DuplicateRequest) (int, any, error) {
	dst, err := h.cfg.Workspace.Duplicate(in.Path)
	return http.StatusCreated, api.DuplicateRequest{Path: dst}, err
}

func (h *handlers) deleteEntry(w http.ResponseWriter, r *http.Request) {
	if err := h.cfg.Workspace.Delete(r.URL.Query().Get("path")); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handlers) getCases(r *http.Request) (api.TestCases, error) {
	return h.cfg.Workspace.TestCases(r.URL.Query().Get("path"))
}

func (h *handlers) putCases(_ *http.Request, in api.TestCases) (int, any, error) {
	v, err := h.cfg.Workspace.SaveTestCases(in)
	return http.StatusOK, api.SavedTestCases{Version: v}, err
}

func (h *handlers) deleteCases(w http.ResponseWriter, r *http.Request) {
	if err := h.cfg.Workspace.DeleteTestCases(r.URL.Query().Get("path")); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handlers) orphanCases(_ *http.Request) (api.OrphanCases, error) {
	return h.cfg.Workspace.OrphanTestCases(), nil
}

func (h *handlers) attachCases(_ *http.Request, in api.AttachTestCases) (int, any, error) {
	return http.StatusOK, in, h.cfg.Workspace.AttachTestCases(in)
}
