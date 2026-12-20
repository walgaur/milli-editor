package server

import (
	"errors"
	"net/http"

	"milli/internal/api"
)

// The open folder, the folder picker, files and test cases. Paths are relative to the
// open folder ("/"-separated), except the folder picker's, which are absolute.

func (s *Server) getWorkspace(*http.Request) (api.Workspace, error) {
	return s.cfg.Workspace.Info(), nil
}

// putWorkspace opens a folder, or switches to the temporary files.
func (s *Server) putWorkspace(_ *http.Request, in api.OpenWorkspaceRequest) (int, any, error) {
	var err error
	switch {
	case in.Temporary && in.Path != "":
		err = badRequest(errors.New("give either path or temporary"))
	case in.Temporary:
		err = s.cfg.Workspace.UseTemporary()
	default:
		err = s.cfg.Workspace.Open(in.Path)
	}
	if err != nil {
		return 0, nil, err
	}
	return http.StatusOK, s.cfg.Workspace.Info(), nil
}

// moveWorkspace moves the temporary files into a folder and opens it.
func (s *Server) moveWorkspace(_ *http.Request, in api.MoveWorkspaceRequest) (int, any, error) {
	if err := s.cfg.Workspace.MoveTemporary(in.Path, in.Overwrite); err != nil {
		return 0, nil, err
	}
	return http.StatusOK, s.cfg.Workspace.Info(), nil
}

// reveal shows a path in the system's file manager.
func (s *Server) reveal(_ *http.Request, in api.RevealRequest) (int, any, error) {
	return 0, nil, s.cfg.Workspace.Reveal(in.Path)
}

func (s *Server) browse(r *http.Request) (api.BrowseResult, error) {
	return s.cfg.Workspace.Browse(r.URL.Query().Get("path"))
}

func (s *Server) makeFolder(_ *http.Request, in api.MakeFolderRequest) (int, any, error) {
	path, err := s.cfg.Workspace.MakeFolder(in.Parent, in.Name)
	return http.StatusCreated, api.MakeFolderResult{Path: path}, err
}

// listFiles lists every file in the open folder, for quick open.
func (s *Server) listFiles(*http.Request) (api.FileList, error) { return s.cfg.Workspace.ListFiles() }

func (s *Server) tree(r *http.Request) (api.TreeResult, error) {
	return s.cfg.Workspace.Tree(r.URL.Query().Get("path"))
}

// readFile is GET /fs/file. With If-None-Match naming the version the page already has, an
// unchanged file is answered 304, without its content: the page asks after every change on
// disk, its own saves included.
func (s *Server) readFile(w http.ResponseWriter, r *http.Request) {
	file, err := s.cfg.Workspace.Read(r.URL.Query().Get("path"))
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

func (s *Server) saveFile(_ *http.Request, in api.SaveFileRequest) (int, any, error) {
	res, err := s.cfg.Workspace.Save(in)
	return http.StatusOK, res, err
}

func (s *Server) createFile(_ *http.Request, in api.PathRequest) (int, any, error) {
	res, err := s.cfg.Workspace.CreateFile(in.Path)
	return http.StatusCreated, res, err
}

func (s *Server) createDir(_ *http.Request, in api.PathRequest) (int, any, error) {
	return http.StatusCreated, in, s.cfg.Workspace.CreateDir(in.Path)
}

func (s *Server) rename(_ *http.Request, in api.RenameRequest) (int, any, error) {
	return http.StatusOK, in, s.cfg.Workspace.Rename(in.From, in.To)
}

// duplicate copies a file or folder next to itself and answers with the copy's path.
func (s *Server) duplicate(_ *http.Request, in api.DuplicateRequest) (int, any, error) {
	dst, err := s.cfg.Workspace.Duplicate(in.Path)
	return http.StatusCreated, api.DuplicateRequest{Path: dst}, err
}

func (s *Server) deleteEntry(w http.ResponseWriter, r *http.Request) {
	if err := s.cfg.Workspace.Delete(r.URL.Query().Get("path")); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) getCases(r *http.Request) (api.TestCases, error) {
	return s.cfg.Workspace.TestCases(r.URL.Query().Get("path"))
}

func (s *Server) putCases(_ *http.Request, in api.TestCases) (int, any, error) {
	v, err := s.cfg.Workspace.SaveTestCases(in)
	return http.StatusOK, api.SavedTestCases{Version: v}, err
}

func (s *Server) deleteCases(w http.ResponseWriter, r *http.Request) {
	if err := s.cfg.Workspace.DeleteTestCases(r.URL.Query().Get("path")); err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) orphanCases(_ *http.Request) (api.OrphanCases, error) {
	return s.cfg.Workspace.OrphanTestCases(), nil
}

func (s *Server) attachCases(_ *http.Request, in api.AttachTestCases) (int, any, error) {
	return http.StatusOK, in, s.cfg.Workspace.AttachTestCases(in)
}

// getBoard answers with the open folder's drawing board (.milli/board.excalidraw).
func (s *Server) getBoard(_ *http.Request) (api.Board, error) {
	return s.cfg.Workspace.Board()
}

func (s *Server) putBoard(_ *http.Request, in api.SaveBoard) (int, any, error) {
	v, err := s.cfg.Workspace.SaveBoard(in)
	return http.StatusOK, v, err
}
