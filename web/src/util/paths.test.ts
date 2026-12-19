import { describe, expect, it } from 'vitest';
import {
  absBasename,
  absPath,
  basename,
  dirname,
  displayPath,
  extname,
  isWithin,
  joinPath,
  relPath,
  replacePrefix,
  validateName,
} from './paths';

describe('workspace paths', () => {
  it('splits and joins', () => {
    expect(basename('dp/lis.py')).toBe('lis.py');
    expect(dirname('dp/lis.py')).toBe('dp');
    expect(dirname('lis.py')).toBe('');
    expect(joinPath('', 'a.c')).toBe('a.c');
    expect(joinPath('dp', 'a.c')).toBe('dp/a.c');
  });

  it('reads extensions in lower case, and not from dotfiles', () => {
    expect(extname('Main.JAVA')).toBe('.java');
    expect(extname('.bashrc')).toBe('');
    expect(extname('Makefile')).toBe('');
  });

  it('knows what lies inside a folder', () => {
    expect(isWithin('dp/lis.py', 'dp')).toBe(true);
    expect(isWithin('dp', 'dp')).toBe(true);
    expect(isWithin('dpx/a', 'dp')).toBe(false);
    expect(isWithin('anything', '')).toBe(true);
  });

  it('moves paths when a folder is renamed', () => {
    expect(replacePrefix('dp/lis.py', 'dp', 'dyn')).toBe('dyn/lis.py');
    expect(replacePrefix('dp', 'dp', 'dyn')).toBe('dyn');
  });
});

describe('validateName', () => {
  it.each(['', ' ', '.', '..', 'a/b', 'a\\b', 'a:b', 'a\u0001'])('rejects %j', (name) => {
    expect(validateName(name)).not.toBeNull();
  });

  it('accepts ordinary names', () => {
    expect(validateName('kadane.cpp')).toBeNull();
    expect(validateName('two pointers.py')).toBeNull();
  });
});

describe('absolute paths', () => {
  it('shows home as ~', () => {
    expect(displayPath('/home/me/code', '/home/me', '/')).toBe('~/code');
    expect(displayPath('/home/me', '/home/me', '/')).toBe('~');
    expect(displayPath('/home/meow', '/home/me', '/')).toBe('/home/meow');
    expect(displayPath('/srv/x', '', '/')).toBe('/srv/x');
  });

  it('takes the last segment', () => {
    expect(absBasename('/a/b', '/')).toBe('b');
    expect(absBasename('/a/b/', '/')).toBe('b');
    expect(absBasename('/', '/')).toBe('/');
  });
});

describe('paths on disk', () => {
  const linux = { root: '/home/u/code', sep: '/' };
  const win = { root: 'C:\\code\\', sep: '\\' };
  it('builds the path of a file in the open folder', () => {
    expect(absPath(linux, 'a/b.cpp')).toBe('/home/u/code/a/b.cpp');
    expect(absPath({ ...linux, root: '/home/u/code/' }, 'b.cpp')).toBe('/home/u/code/b.cpp');
    expect(absPath(linux, '')).toBe('/home/u/code');
    expect(absPath({ root: '/', sep: '/' }, 'etc/x')).toBe('/etc/x');
    expect(absPath(win, 'a/b.cpp')).toBe('C:\\code\\a\\b.cpp');
  });
  it('finds the path in the open folder of a place on disk', () => {
    expect(relPath(linux, '/home/u/code/a/b.cpp')).toBe('a/b.cpp');
    expect(relPath(linux, '/home/u/code')).toBe('');
    expect(relPath(linux, '/home/u/codes/x')).toBeNull();
    expect(relPath(linux, '/etc')).toBeNull();
    expect(relPath(win, 'C:\\code\\a\\b.cpp')).toBe('a/b.cpp');
    expect(relPath({ root: '/', sep: '/' }, '/etc/x')).toBe('etc/x');
  });
});
