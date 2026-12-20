package workspace

import (
	"errors"
	"fmt"
	"io/fs"
	"os"

	"milli/internal/api"
	"milli/internal/fsutil"
	"milli/internal/testcases"
)

// BoardFile is the drawing board's file, in the open folder's .milli. It's a plain
// .excalidraw file: whether it goes into git is the user's choice.
const BoardFile = "board.excalidraw"

// ErrNoFolder: the board is kept in an open folder, and the temporary files aren't one.
var ErrNoFolder = errors.New("open a folder to keep a board in it")

// boardFolder is the open folder, or ErrNoFolder with the temporary files.
func (s *Service) boardFolder() (string, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.temporary || s.root == "" {
		return "", ErrNoFolder
	}
	return s.root, nil
}

// Board reads the open folder's board; with none yet it's empty (no content, no version).
func (s *Service) Board() (api.Board, error) {
	folder, err := s.boardFolder()
	if err != nil {
		return api.Board{}, err
	}
	root, err := testcases.OpenDir(folder, false)
	if errors.Is(err, fs.ErrNotExist) {
		return api.Board{Folder: folder}, nil
	}
	if err != nil {
		return api.Board{}, err
	}
	defer root.Close()
	b, err := readBoard(root)
	b.Folder = folder
	return b, err
}

// SaveBoard writes the board when the file on disk is still the version the page had
// (in.BaseVersion; "" = there was none) in the folder still open (in.Folder), making
// .milli if need be.
func (s *Service) SaveBoard(in api.SaveBoard) (api.BoardVersion, error) {
	if len(in.Content) > api.MaxBoardBytes {
		return api.BoardVersion{}, fmt.Errorf("the board is %d MB: %w", len(in.Content)>>20, ErrTooLarge)
	}
	folder, err := s.boardFolder()
	if err != nil {
		return api.BoardVersion{}, err
	}
	if in.Folder != folder {
		return api.BoardVersion{}, fmt.Errorf("the board was read from another folder: %w", ErrConflict)
	}
	s.boardMu.Lock()
	defer s.boardMu.Unlock()
	root, err := testcases.OpenDir(folder, true)
	if err != nil {
		return api.BoardVersion{}, err
	}
	defer root.Close()
	current, err := readBoard(root)
	if err != nil {
		return api.BoardVersion{}, err
	}
	if current.Version != in.BaseVersion {
		return api.BoardVersion{}, fmt.Errorf("the board: %w", ErrConflict)
	}
	data := []byte(in.Content)
	if err := fsutil.WriteFileIn(root, BoardFile, data, 0o644); err != nil {
		return api.BoardVersion{}, err
	}
	return api.BoardVersion{Version: version(data)}, nil
}

// readBoard reads the board in .milli (root); only a regular file is opened (a named
// pipe would block).
func readBoard(root *os.Root) (api.Board, error) {
	info, err := root.Lstat(BoardFile)
	if errors.Is(err, fs.ErrNotExist) {
		return api.Board{}, nil
	}
	switch {
	case err != nil:
		return api.Board{}, err
	case !info.Mode().IsRegular():
		return api.Board{}, fmt.Errorf("%s/%s: %w", testcases.FolderDir, BoardFile, ErrNotAFile)
	case info.Size() > api.MaxBoardBytes:
		return api.Board{}, fmt.Errorf("the board is %d MB: %w", info.Size()>>20, ErrTooLarge)
	}
	data, err := root.ReadFile(BoardFile)
	if err != nil {
		return api.Board{}, err
	}
	return api.Board{Content: string(data), Version: version(data)}, nil
}
