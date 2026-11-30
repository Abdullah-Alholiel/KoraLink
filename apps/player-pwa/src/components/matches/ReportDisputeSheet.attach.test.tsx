/**
 * ReportDisputeSheet — evidence attachments (run #244).
 *
 * pick → preview → remove; an oversized (>3 MB) pick shows the localized
 * tooLarge copy; submitting with no files calls onSubmit with [] (the hook
 * then posts exactly the pre-attachment body — see useDisputes.test.tsx).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@/messages/en.json';
import arMessages from '@/messages/ar.json';
import ReportDisputeSheet from './ReportDisputeSheet';

function renderSheet(onSubmit = vi.fn(), locale: 'en' | 'ar' = 'en') {
    render(
        <NextIntlClientProvider messages={locale === 'ar' ? arMessages : enMessages} locale={locale}>
            <ReportDisputeSheet
                isOpen
                onClose={() => {}}
                matchTitle="Friday 5v5"
                openDispute={null}
                isPending={false}
                onSubmit={onSubmit}
            />
        </NextIntlClientProvider>,
    );
    return onSubmit;
}

function imageFile(name: string, bytes: number): File {
    const f = new File([new Uint8Array(Math.min(bytes, 16))], name, { type: 'image/jpeg' });
    Object.defineProperty(f, 'size', { value: bytes });
    return f;
}

function pick(...files: File[]) {
    const input = screen.getByTestId('dispute-attach-input') as HTMLInputElement;
    fireEvent.change(input, { target: { files } });
}

describe('ReportDisputeSheet attach section (run #244)', () => {
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let seq = 0;

    beforeEach(() => {
        seq = 0;
        URL.createObjectURL = vi.fn(() => `blob:preview-${++seq}`);
        URL.revokeObjectURL = vi.fn();
    });
    afterEach(() => {
        URL.createObjectURL = origCreate;
        URL.revokeObjectURL = origRevoke;
    });

    it('renders the localized attach section', () => {
        renderSheet();
        expect(screen.getAllByText(enMessages.dispute.attach).length).toBeGreaterThan(0);
        expect(screen.getByText(enMessages.dispute.attachHint)).toBeTruthy();
    });

    it('pick → preview thumbnail → remove', () => {
        renderSheet();
        pick(imageFile('receipt.jpg', 1024));
        const thumb = screen.getByAltText('receipt.jpg') as HTMLImageElement;
        expect(thumb.getAttribute('src')).toBe('blob:preview-1');

        fireEvent.click(screen.getByRole('button', { name: enMessages.dispute.removeAttachment }));
        expect(screen.queryByAltText('receipt.jpg')).toBeNull();
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview-1');
    });

    it('caps at 3 attachments and hides the picker when full', () => {
        renderSheet();
        pick(imageFile('a.jpg', 10), imageFile('b.jpg', 10), imageFile('c.jpg', 10), imageFile('d.jpg', 10));
        expect(screen.getAllByRole('button', { name: enMessages.dispute.removeAttachment })).toHaveLength(3);
        expect(screen.queryByTestId('dispute-attach-input')).toBeNull();
    });

    it('an oversized file shows the localized tooLarge error and is not attached', () => {
        renderSheet();
        pick(imageFile('huge.jpg', 3 * 1024 * 1024 + 1));
        expect(screen.getByRole('alert').textContent).toBe(enMessages.dispute.tooLarge);
        expect(screen.queryByAltText('huge.jpg')).toBeNull();
    });

    it('tooLarge copy is localized in Arabic', () => {
        renderSheet(vi.fn(), 'ar');
        pick(imageFile('huge.jpg', 4 * 1024 * 1024));
        expect(screen.getByRole('alert').textContent).toBe(arMessages.dispute.tooLarge);
    });

    it('submit with no files passes an empty file list (old request shape)', () => {
        const onSubmit = renderSheet();
        fireEvent.click(screen.getByRole('radio', { name: enMessages.dispute.cat_other }));
        fireEvent.click(screen.getByRole('button', { name: enMessages.dispute.submit }));
        expect(onSubmit).toHaveBeenCalledWith('other', '', []);
    });

    it('submit with picked files passes them through', () => {
        const onSubmit = renderSheet();
        const file = imageFile('pitch.jpg', 2048);
        fireEvent.click(screen.getByRole('radio', { name: enMessages.dispute.cat_pitch_condition }));
        pick(file);
        fireEvent.click(screen.getByRole('button', { name: enMessages.dispute.submit }));
        expect(onSubmit).toHaveBeenCalledWith('pitch_condition', '', [file]);
    });
});
